---
title: MySQL 唯一索引在并发「先删后增」下的唯一键冲突
date: 2026-11-19
description: 并发「先删后增」为什么会报 1062：现象、原因与解决方案，附可逐步播放的 InnoDB 锁观测台。
tags: [MySQL, 并发, 索引, InnoDB]
---

# MySQL 唯一索引在并发「先删后增」下的唯一键冲突

T1 删掉 `A001`，又插回 `A001`，还没有提交；T2 只是插入同一个键。T1 提交后，T2 收到 `Duplicate entry`，最终表里却只有一行。删都删过了，为什么还会冲突？

## 现象

表 `t_uk` 有自增主键 `id`，`biz_no` 上有唯一索引 `uk_biz_no`，初始只有一行 `('A001', 0)`（id=1）。MySQL 8.0.46，InnoDB，`REPEATABLE READ`，最小复现：

```sql
-- T1
BEGIN;
DELETE FROM t_uk WHERE biz_no = 'A001';                    -- 影响 1 行
INSERT INTO t_uk (biz_no, status) VALUES ('A001', 1);      -- 成功，不提交
-- T2
BEGIN;
INSERT INTO t_uk (biz_no, status) VALUES ('A001', 2);      -- 阻塞
-- T1
COMMIT;                                                    -- T2 随即 1062
```

```text
ERROR 1062 (23000): Duplicate entry 'A001' for key 't_uk.uk_biz_no'
```

T2 的 `INSERT` 可能立即返回 1062，也可能先阻塞（直到 T1 提交，或等到 `innodb_lock_wait_timeout` 返回 1205）。主场景实测阻塞约 1.2 秒，等于 T1 从执行到提交的间隔；T2 全程没有执行 `DELETE`。

把步骤放慢，就是下面的锁观测台。点「播放」可自动走完，也可以逐帧或按方向键：

<LockLab preset="conflict" />

同一个观测台里还有三个对照：T1 只删不插时，T1 提交则 T2 插入成功，T1 回滚则 T2 收到 1062；双方都删增时，T2 会先阻塞在自己的 `DELETE` 上，之后成功。**不是所有「先删后增」都会 1062。**

## 原因

**唯一性检查是当前读。** 普通 `SELECT` 在 RR 下是快照读，但唯一性检查必须读最新已提交的数据。另起一张没有 A001 的表，T2 在同一个事务里：

```sql
SELECT COUNT(*) FROM t_uk WHERE biz_no = 'A001';   -- 0
-- T1 INSERT ('A001', 1) 并 COMMIT
SELECT COUNT(*) FROM t_uk WHERE biz_no = 'A001';   -- 仍为 0
INSERT INTO t_uk (biz_no, status) VALUES ('A001', 2);  -- 1062
```

改成 `READ COMMITTED` 实测同样阻塞并返回 1062。

**重复键检查会加 S 锁。** [MySQL 8.0 文档](https://dev.mysql.com/doc/refman/8.0/en/innodb-locks-set.html) 写明：重复键错误会在重复的索引记录上加共享锁。T2 的 `INSERT` 先申请 `('A001', 1)` 上的 S 锁，但它与 T1 的 `X,REC_NOT_GAP` 冲突；T1 提交后 T2 拿到 S 锁，才看到已提交的新行 `('A001', 2)`，返回 1062。

T1 执行 `DELETE` 并 `INSERT`、尚未提交时，`data_locks` 的关键读数（只截相关行）：

```text
INDEX_NAME   LOCK_MODE        LOCK_STATUS  LOCK_DATA
PRIMARY      X,REC_NOT_GAP    GRANTED      1
uk_biz_no    X,REC_NOT_GAP    GRANTED      'A001', 1
uk_biz_no    S,GAP            GRANTED      'A001', 1
uk_biz_no    S,GAP            GRANTED      'A001', 2
uk_biz_no    S                GRANTED      supremum pseudo-record
```

`DELETE` 等值命中唯一索引时只有记录锁（`REC_NOT_GAP`），没有 gap 锁——同间隙插入别的键不会被挡。`DELETE` 只是 delete-mark，记录仍在索引里；新增的 `S,GAP` / `S` 来自重复键检查。T2 等的是旧记录，不是 T1 刚插入的新行。另外，报 1062 后若不回滚，T2 会继续持有 `('A001', 1)` 和 `('A001', 2)` 上的 S 锁到事务结束。

`DELETE` 的记录要等 purge 线程确认没有活跃 Read View 需要它之后才物理清理。但「purge 延迟单独导致 1062」本组实验没有隔离验证，这里只作机制解释。

**多个等待者可能死锁。** S1 删除但不提交；S2、S3 都 `INSERT` 同一个键；S1 提交后，S2、S3 各拿到旧记录上的 S 锁，但 `INSERT` 还要 X 记录锁，二者互等，InnoDB 回滚一方：

<LockLab preset="deadlock" />

实测 S2 成功，S3 返回 1213；`SHOW ENGINE INNODB STATUS` 显示二者都持有 `S locks rec but not gap`、等待 `X locks rec but not gap`。在 `t_uk` 上做「各删各键、再各插各键」时，多次重跑还会在 1213 与 1205 之间摆动。线上看到的不一定是 1062。

## 解决方案

**1. 用唯一键定位 `DELETE`，别用旧主键。** 旧主键可能已经指向不存在的行：

```sql
DELETE FROM t_uk WHERE id = 105;                         -- 影响 0 行
INSERT INTO t_uk (biz_no, status) VALUES ('A001', 2);    -- 1062

DELETE FROM t_uk WHERE biz_no = 'A001';                  -- 影响 1 行
INSERT INTO t_uk (biz_no, status) VALUES ('A001', 2);    -- 成功
```

`biz_no` 上必须有唯一索引。

**2. `SELECT ... FOR UPDATE` 先占位，只对已存在的行有效。** A 先 `FOR UPDATE` 拿到 `X,REC_NOT_GAP`，B 的 `FOR UPDATE` 阻塞；A 删增并提交后，B 的 `DELETE` 影响 1 行、`INSERT` 成功。行不存在时，`FOR UPDATE` 只加 `X,GAP`，而 gap 锁彼此兼容：两个会话都能「占位成功」，随后各自 `INSERT`，一方成功、一方 1213。下面的观测台可以逐帧看这两个场景：

<LockLab preset="placeholder" />

**3. 不要用 `REPLACE INTO` 或 upsert 当万能补丁。** `REPLACE` 会加 next-key lock，范围可能远超一行；它是「删后插入」，实测自增 id 从 16 变 17，会改主键，并多触发一次删除（触发器、外键级联要留意）。`INSERT ... ON DUPLICATE KEY UPDATE` 在唯一键冲突时加 X next-key lock，而且是就地 UPDATE、不产生新行——对方先删增并提交时，它改的是对方的行（`status` 更新，`id` 仍是 11）。先确认语义是不是你要的「新行」。

**4. 把 1062 当作正常的并发结果。** 捕获 `DuplicateKeyException` 后：回滚或结束事务（否则会继续持有 S 锁），再选择「限制次数 + 随机退避」重试整个删增，或转为 UPDATE 已存在的行。不要无限重试。

**5. 缩短事务。** 把批量删增拆成小事务，避免单事务内先删大量行再逐条插回，`innodb_lock_wait_timeout` 也别设得过大（默认 50 秒）。

| 做法 | 建议 | 关键前提 / 代价 |
| --- | --- | --- |
| 用唯一键定位 `DELETE` | 推荐 | `biz_no` 上必须有唯一索引 |
| `FOR UPDATE` 占位 | 仅行存在时 | 行不存在时 gap 锁互不排斥 |
| 捕获 1062 后重试 / 改 UPDATE | 推荐 | 先回滚，限制次数并退避 |
| 改隔离级别到 RC | 不推荐 | 实测同样 1062 |
| `REPLACE INTO` | 不推荐 | next-key lock 范围大；删插语义改变主键 |
| `ON DUPLICATE KEY UPDATE` | 视语义而定 | 不产生新行；唯一键冲突加 X next-key lock |

---

实测环境：MySQL 8.0.46 / InnoDB / `REPEATABLE READ`。锁快照来自 `performance_schema.data_locks` / `data_lock_waits`。5.7 文档表述一致，但未在本机实测。文中三处「锁观测台」只画当前步骤的关键锁，不是完整导出。
