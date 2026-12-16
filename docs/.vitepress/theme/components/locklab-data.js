// @ts-check
/**
 * 锁观测台（Lock Lab）的场景脚本。
 *
 * 每个 step 都是一张静态快照，便于和正文里的 data_locks 实测片段逐条对照。
 * locks 只列「与当前一步有关的关键锁」；不是完整 data_locks 导出。
 * 场景里的中文说明允许 <code> 标签，组件用 v-html 渲染（数据全部为站内静态文案）。
 */

function row(key, label, sub, note, tone = 'live') {
  return { key, kind: 'row', label, sub, note, tone };
}

function r1(note, tone = 'live') {
  return row('r1', "'A001'", 'id=1 · status=0', note, tone);
}

function r2(status, note, tone = 'live') {
  return row('r2', "'A001'", 'id=2 · status=' + status, note, tone);
}

function r3(status, note, tone = 'live') {
  return row('r3', "'A001'", 'id=3 · status=' + status, note, tone);
}

function r5(note, tone = 'live') {
  return row('r5', "'A005'", 'id=2 · status=1', note, tone);
}

function sup(note = '索引末端 · 伪记录') {
  return { key: 'sup', kind: 'supremum', label: 'supremum', note, tone: 'supremum' };
}

function gap(note = 'A005 会插在这个间隙') {
  return { key: 'gap', kind: 'gap', label: 'gap', note, tone: 'gap' };
}

function lock(owner, record, mode, index = 'uk', status = 'granted') {
  return { owner, record, mode, index, status };
}

/** 会话快照：done = 已完成的脚本行数；cur 指向下一行的临时状态。 */
const S = {
  idle: () => ({ state: 'idle', done: 0 }),
  active: (done) => ({ state: 'active', done }),
  done: (n) => ({ state: 'done', done: n }),
  rolledback: (n, bad) => ({ state: 'rolledback', done: n, ...(bad ? { bad } : {}) }),
  waiting: (done, note) => ({ state: 'waiting', done, cur: 'waiting', note }),
  error: (done, note, label) => ({
    state: 'error',
    done,
    cur: 'error',
    note,
    ...(label ? { label } : {})
  }),
  running: (done, note) => ({ state: 'active', done, cur: 'running', note })
};

const BEGIN = { id: 'begin', sql: 'BEGIN' };
const COMMIT = { id: 'commit', sql: 'COMMIT', ok: 'Query OK' };
const ROLLBACK = { id: 'rollback', sql: 'ROLLBACK', ok: 'Query OK' };

const DEL_A001 = {
  id: 'del',
  sql: "DELETE FROM t_uk WHERE biz_no = 'A001'",
  ok: 'Query OK · 1 row affected'
};

function insA001(status) {
  return {
    id: 'ins',
    sql: "INSERT INTO t_uk (biz_no, status) VALUES ('A001', " + status + ')',
    ok: 'Query OK · 1 row affected'
  };
}

const SEL_A001 = {
  id: 'sel',
  sql: "SELECT id FROM t_uk WHERE biz_no = 'A001' FOR UPDATE",
  ok: '返回 1 行'
};

const SEL_A005 = {
  id: 'sel',
  sql: "SELECT id FROM t_uk WHERE biz_no = 'A005' FOR UPDATE",
  ok: 'Empty set · 0 行'
};

const INS_A005 = {
  id: 'ins',
  sql: "INSERT INTO t_uk (biz_no, status) VALUES ('A005', 1)",
  ok: 'Query OK · 1 row affected'
};

const T1_DELETE_LOCKS = [
  lock('T1', 'r1', 'X,REC_NOT_GAP', 'uk'),
  lock('T1', 'r1', 'X,REC_NOT_GAP', 'pk')
];

const T1_INSERT_LOCKS = [
  ...T1_DELETE_LOCKS,
  lock('T1', 'r1', 'S,GAP', 'uk'),
  lock('T1', 'r2', 'S,GAP', 'uk'),
  lock('T1', 'sup', 'S', 'uk')
];

const ERR_1062 = "ERROR 1062 (23000) · Duplicate entry 'A001' for key 't_uk.uk_biz_no'";
const ERR_1213 = 'ERROR 1213 (40001) · Deadlock found when trying to get lock; try restarting transaction';

/* ------------------------------------------------------------------ */
/* 预设一：conflict —— 主场景与三个对照                                  */
/* ------------------------------------------------------------------ */

const main = {
  id: 'main',
  tab: '主场景',
  name: 'T1 删增未提交，T2 只插同一个键',
  blurb: 'T1 删掉 A001 又插回 A001，不提交；T2 只执行 INSERT。',
  sessions: [
    { id: 'T1', lines: [BEGIN, DEL_A001, insA001(1), COMMIT] },
    { id: 'T2', lines: [BEGIN, insA001(2), ROLLBACK] }
  ],
  steps: [
    {
      title: '起点：一行 A001，两个空闲会话',
      text: "表里只有一行：<code>id=1</code>、<code>biz_no='A001'</code>、<code>status=0</code>。盯住两样东西：<code>uk_biz_no</code> 上这条记录的形态，以及它身上的锁。",
      tone: 'neutral',
      s: { T1: S.idle(), T2: S.idle() },
      records: [r1('有效记录'), sup()],
      locks: []
    },
    {
      title: 'T1 · DELETE：打上删除印记，留下 X 记录锁',
      text: '<code>DELETE</code> 把记录标成 delete-mark，但不会立刻抹掉它。等值命中唯一索引，<code>uk_biz_no</code> 和 <code>PRIMARY</code> 上各加一把 <code>X,REC_NOT_GAP</code>：只锁这条记录，不锁间隙。',
      tone: 'neutral',
      s: { T1: S.active(2), T2: S.idle() },
      records: [r1('T1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: T1_DELETE_LOCKS
    },
    {
      title: 'T1 · INSERT：同键的新旧两条记录同时在场',
      text: 'T1 插入 <code>status=1</code> 的新行 id=2。唯一索引里同时有带删除印记的旧记录，和尚未提交的新记录。快照里多出的 <code>S,GAP</code> 与 <code>S</code> 来自重复键检查——它还盯着旧记录。',
      tone: 'neutral',
      s: { T1: S.active(3), T2: S.idle() },
      records: [r1('T1 的 delete-mark · 旧记录', 'deleted'), r2(1, 'T1 新行 · 未提交', 'new'), sup()],
      locks: T1_INSERT_LOCKS
    },
    {
      title: 'T2 · INSERT：重复键检查被挡在旧记录上',
      text: 'T2 的唯一性检查要先读旧记录 <code>(\'A001\', 1)</code>，于是申请 S 锁；这和 T1 的 <code>X,REC_NOT_GAP</code> 冲突，T2 只能排队。此刻 T2 一个字都没写进去。',
      tone: 'wait',
      s: { T1: S.active(3), T2: S.waiting(1, "等待 S 锁 · ('A001', 1)") },
      records: [r1('T1 的 delete-mark · 旧记录', 'deleted'), r2(1, 'T1 新行 · 未提交', 'new'), sup()],
      locks: [...T1_INSERT_LOCKS, lock('T2', 'r1', 'S', 'uk', 'waiting')]
    },
    {
      title: 'T1 · COMMIT：X 锁释放，T2 拿到 S 锁',
      text: 'T1 提交，旧记录上的 X 锁放开，T2 等的 S 锁立刻到手。但拿到锁只是拿到「检查资格」：它还要读完旧记录，确认唯一键是否真的被占用。',
      tone: 'neutral',
      s: { T1: S.done(4), T2: S.running(1, '拿到 S 锁，继续检查') },
      records: [r1('T1 的 delete-mark · 已提交', 'deleted'), r2(1, 'T1 新行 · 已提交'), sup()],
      locks: [lock('T2', 'r1', 'S', 'uk')]
    },
    {
      title: 'T2 · ERROR 1062：等的是旧记录，定案的是新行',
      text: "S 锁到手后，T2 的当前读看到 T1 已提交的新行 <code>('A001', 2)</code>：这个键已经被占用，1062 抛出。它刚才等的 S 锁在旧记录上；若此时不回滚，两把 S 锁会留到事务结束。",
      tone: 'danger',
      s: { T1: S.done(4), T2: S.error(1, ERR_1062, '报错 · 事务未结束') },
      records: [r1('T1 的 delete-mark · 已提交', 'deleted'), r2(1, 'T1 新行 · 已提交'), sup()],
      locks: [lock('T2', 'r1', 'S', 'uk'), lock('T2', 'r2', 'S', 'uk')]
    },
    {
      title: 'T2 · ROLLBACK：表里只剩 T1 的新行',
      text: 'T2 回滚，S 锁释放。查询可见的只剩 id=2、status=1 这一行。回看全程：T2 没有删过任何行，却被一个「删过又插回来」的键挡在门外。',
      tone: 'neutral',
      s: { T1: S.done(4), T2: S.rolledback(3, { 1: ERR_1062 }) },
      records: [r1('delete-mark · 已提交 · 等待 purge', 'deleted'), r2(1, '有效记录 · T1 的行'), sup()],
      locks: []
    }
  ]
};

const deleteCommit = {
  id: 'delete-commit',
  tab: '只删不插 · COMMIT',
  name: 'T1 只做 DELETE 并提交，T2 的 INSERT 成功',
  blurb: 'T1 只删不插；T2 等锁之后，T1 一提交，T2 就能插入。',
  sessions: [
    { id: 'T1', lines: [BEGIN, DEL_A001, COMMIT] },
    { id: 'T2', lines: [BEGIN, insA001(2), COMMIT] }
  ],
  steps: [
    {
      title: '起点：还是那一行 A001',
      text: '同样的表，同样一行 A001。区别只有一个：T1 删完之后，不再插回同键。',
      tone: 'neutral',
      s: { T1: S.idle(), T2: S.idle() },
      records: [r1('有效记录'), sup()],
      locks: []
    },
    {
      title: 'T1 · DELETE：只删，不插',
      text: '<code>DELETE</code> 把 A001 标成 delete-mark，并留下 <code>X,REC_NOT_GAP</code>。到这一步为止，和主场景一模一样。',
      tone: 'neutral',
      s: { T1: S.active(2), T2: S.idle() },
      records: [r1('T1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: T1_DELETE_LOCKS
    },
    {
      title: 'T2 · INSERT：只做了 DELETE，也已经在挡路',
      text: 'T1 只做了 DELETE，还没提交；T2 插入 A001 时，重复键检查仍要旧记录上的 S 锁，被 T1 的 <code>X,REC_NOT_GAP</code> 挡住。注意：T1 还没执行 INSERT，T2 就已经在等了。',
      tone: 'wait',
      s: { T1: S.active(2), T2: S.waiting(1, "等待 S 锁 · ('A001', 1)") },
      records: [r1('T1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: [...T1_DELETE_LOCKS, lock('T2', 'r1', 'S', 'uk', 'waiting')]
    },
    {
      title: 'T1 · COMMIT：T2 的 INSERT 成功',
      text: 'T1 提交，旧记录变成已提交的 delete-mark，不再是一条有效的同键记录。T2 等到的 S 锁看到这一点，INSERT 成功：id=2、status=2。',
      tone: 'ok',
      s: { T1: S.done(3), T2: S.active(2) },
      records: [r1('delete-mark · 已提交 · 等待 purge', 'deleted'), r2(2, 'T2 新行 · 未提交', 'new'), sup()],
      locks: [lock('T2', 'r1', 'S', 'uk')]
    },
    {
      title: 'T2 · COMMIT：只删不插，没有 1062',
      text: '最终查询可见的只有 T2 插入的一行。T1 只删不插时，后来者等的是「删除事务的最终状态」：提交就成功；若是回滚，旧行恢复，结果就会变成 1062。',
      tone: 'ok',
      s: { T1: S.done(3), T2: S.done(3) },
      records: [r1('delete-mark · 已提交 · 等待 purge', 'deleted'), r2(2, '有效记录 · T2 的行'), sup()],
      locks: []
    }
  ]
};

const deleteRollback = {
  id: 'delete-rollback',
  tab: '只删不插 · ROLLBACK',
  name: 'T1 只做 DELETE 后回滚，T2 收到 1062',
  blurb: 'T1 只删不插，但最终回滚；旧行恢复，T2 的 INSERT 收到 1062。',
  sessions: [
    { id: 'T1', lines: [BEGIN, DEL_A001, ROLLBACK] },
    { id: 'T2', lines: [BEGIN, insA001(2), ROLLBACK] }
  ],
  steps: [
    {
      title: '起点：T1 删完会回滚',
      text: '相同的起点，相同的只删不插。区别是 T1 最后执行的将是 <code>ROLLBACK</code>。',
      tone: 'neutral',
      s: { T1: S.idle(), T2: S.idle() },
      records: [r1('有效记录'), sup()],
      locks: []
    },
    {
      title: 'T1 · DELETE：只删，不插',
      text: '<code>DELETE</code> 把 A001 标成 delete-mark，并留下 <code>X,REC_NOT_GAP</code>。',
      tone: 'neutral',
      s: { T1: S.active(2), T2: S.idle() },
      records: [r1('T1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: T1_DELETE_LOCKS
    },
    {
      title: 'T2 · INSERT：同样排队等 S 锁',
      text: 'T2 插入 A001，重复键检查要旧记录上的 S 锁，被 T1 的 X 锁挡住。到这里，和「只删不插 · COMMIT」完全一样。',
      tone: 'wait',
      s: { T1: S.active(2), T2: S.waiting(1, "等待 S 锁 · ('A001', 1)") },
      records: [r1('T1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: [...T1_DELETE_LOCKS, lock('T2', 'r1', 'S', 'uk', 'waiting')]
    },
    {
      title: 'T1 · ROLLBACK：旧行复活，T2 收到 1062',
      text: 'T1 回滚，delete-mark 撤销，id=1 的旧行重新生效。T2 的 S 锁拿到手时，看到的是一个仍然有效的 A001 —— 1062。',
      tone: 'danger',
      s: { T1: S.rolledback(3), T2: S.error(1, ERR_1062, '报错 · 事务未结束') },
      records: [r1('有效记录 · 回滚后恢复'), sup()],
      locks: [lock('T2', 'r1', 'S', 'uk')]
    },
    {
      title: 'T2 · ROLLBACK：一切回到起点',
      text: 'T2 回滚后，表和最开始一模一样。同一个「T1 只删不插，T2 插入」的时序，结果由 T1 的最终状态决定：提交则 T2 成功，回滚则 T2 报 1062。',
      tone: 'neutral',
      s: { T1: S.rolledback(3), T2: S.rolledback(3, { 1: ERR_1062 }) },
      records: [r1('有效记录'), sup()],
      locks: []
    }
  ]
};

const both = {
  id: 'both',
  tab: '双方都删增',
  name: '两个事务都做「先删后增」',
  blurb: 'T1、T2 都执行 DELETE → INSERT；T2 会在 DELETE 处排队，然后成功。',
  sessions: [
    { id: 'T1', lines: [BEGIN, DEL_A001, insA001(1), COMMIT] },
    { id: 'T2', lines: [BEGIN, DEL_A001, insA001(2), COMMIT] }
  ],
  steps: [
    {
      title: '起点：两个会话都要完整删增',
      text: '同样的起点。这一次，两个会话都要完整地做一遍「先删后增」。',
      tone: 'neutral',
      s: { T1: S.idle(), T2: S.idle() },
      records: [r1('有效记录'), sup()],
      locks: []
    },
    {
      title: 'T1 · DELETE：先拿到旧记录的 X 锁',
      text: '<code>DELETE</code> 标下 delete-mark，并在 <code>uk_biz_no</code> 与 <code>PRIMARY</code> 上留下 <code>X,REC_NOT_GAP</code>。',
      tone: 'neutral',
      s: { T1: S.active(2), T2: S.idle() },
      records: [r1('T1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: T1_DELETE_LOCKS
    },
    {
      title: 'T1 · INSERT：同键新行，T1 还没提交',
      text: 'T1 插入 id=2 的新行。旧记录带着删除印记，新记录还没提交；这个键的锁还都在 T1 手里。',
      tone: 'neutral',
      s: { T1: S.active(3), T2: S.idle() },
      records: [r1('T1 的 delete-mark · 旧记录', 'deleted'), r2(1, 'T1 新行 · 未提交', 'new'), sup()],
      locks: T1_INSERT_LOCKS
    },
    {
      title: 'T2 · DELETE：这次先在 DELETE 排队',
      text: 'T2 也来删同一个 A001。<code>DELETE</code> 是当前读，要拿 X 记录锁；而锁还在 T1 手里。于是 T2 阻塞在 <code>DELETE</code>，连自己的 <code>INSERT</code> 都还没走到。',
      tone: 'wait',
      s: { T1: S.active(3), T2: S.waiting(1, '等待 X 记录锁 · 被 T1 挡住') },
      records: [r1('T1 的 delete-mark · 旧记录', 'deleted'), r2(1, 'T1 新行 · 未提交', 'new'), sup()],
      locks: [...T1_INSERT_LOCKS, lock('T2', 'r1', 'X,REC_NOT_GAP', 'uk', 'waiting')]
    },
    {
      title: 'T1 · COMMIT：T2 的 DELETE 被放行',
      text: 'T1 提交后，T2 的 DELETE 才执行：影响 1 行 —— 删掉的正是 T1 刚插入的 id=2。现在轮到 T2 来插入自己的新行了。',
      tone: 'neutral',
      s: { T1: S.done(4), T2: S.active(2) },
      records: [r1('delete-mark · 已提交', 'deleted'), r2(1, 'T2 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: [lock('T2', 'r2', 'X,REC_NOT_GAP', 'uk')]
    },
    {
      title: 'T2 · INSERT：同键重新插入，成功',
      text: 'T2 接着插入 <code>status=2</code> 的 A001（id=3），成功。它已经用 DELETE 拿到了这一行的 X 锁，成为当前持有者；两个对称的「先删后增」被串行化，没有 1062。',
      tone: 'ok',
      s: { T1: S.done(4), T2: S.active(3) },
      records: [
        r1('delete-mark · 已提交', 'deleted'),
        r2(1, 'T2 的 delete-mark · 未提交', 'deleted'),
        r3(2, 'T2 新行 · 未提交', 'new'),
        sup()
      ],
      locks: [lock('T2', 'r2', 'X,REC_NOT_GAP', 'uk')]
    },
    {
      title: 'T2 · COMMIT：串行完成，一行收场',
      text: '最终查询可见的只有 T2 的 id=3。对照主场景可以看到：1062 并非「先删后增」的必然产物；当两边都删增时，结果是把对方等成串行执行。',
      tone: 'ok',
      s: { T1: S.done(4), T2: S.done(4) },
      records: [
        r1('delete-mark · 已提交', 'deleted'),
        r2(1, 'T2 的 delete-mark · 未提交', 'deleted'),
        r3(2, '有效记录 · T2 的行'),
        sup()
      ],
      locks: []
    }
  ]
};

/* ------------------------------------------------------------------ */
/* 预设二：deadlock —— 三会话死锁                                       */
/* ------------------------------------------------------------------ */

const deadlock = {
  id: 'deadlock',
  tab: '三会话死锁',
  name: '三个会话争同一个键，形成死锁',
  blurb: 'S1 删除未提交，S2、S3 先后 INSERT 同键；S1 提交后，两者互相等待。',
  sessions: [
    { id: 'S1', lines: [BEGIN, DEL_A001, COMMIT] },
    { id: 'S2', lines: [BEGIN, insA001(2), COMMIT] },
    { id: 'S3', lines: [BEGIN, insA001(3)] }
  ],
  steps: [
    {
      title: '起点：三个会话，一行 A001',
      text: '表里还是一行 A001。这一次是三个会话：S1 删，S2 和 S3 都来插同一个键。',
      tone: 'neutral',
      s: { S1: S.idle(), S2: S.idle(), S3: S.idle() },
      records: [r1('有效记录'), sup()],
      locks: []
    },
    {
      title: 'S1 · DELETE：先拿走 X 锁',
      text: 'S1 删掉 A001 但不提交，在旧记录上留下 <code>X,REC_NOT_GAP</code>。S2、S3 都还没开始。',
      tone: 'neutral',
      s: { S1: S.active(2), S2: S.idle(), S3: S.idle() },
      records: [r1('S1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: [lock('S1', 'r1', 'X,REC_NOT_GAP', 'uk'), lock('S1', 'r1', 'X,REC_NOT_GAP', 'pk')]
    },
    {
      title: 'S2 · INSERT：申请 S 锁，排队',
      text: "S2 的重复键检查要先拿旧记录上的 S 锁，被 S1 的 X 锁挡住。S2 开始等待。",
      tone: 'wait',
      s: { S1: S.active(2), S2: S.waiting(1, "等待 S 锁 · ('A001', 1)"), S3: S.idle() },
      records: [r1('S1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: [
        lock('S1', 'r1', 'X,REC_NOT_GAP', 'uk'),
        lock('S1', 'r1', 'X,REC_NOT_GAP', 'pk'),
        lock('S2', 'r1', 'S', 'uk', 'waiting')
      ]
    },
    {
      title: 'S3 · INSERT：第二个排队者',
      text: "S3 也插入同一个 A001，同样申请 <code>('A001', 1)</code> 上的 S 锁，继续排队。S 锁彼此兼容，可 S1 的 X 锁还没放。",
      tone: 'wait',
      s: { S1: S.active(2), S2: S.waiting(1, "等待 S 锁 · ('A001', 1)"), S3: S.waiting(1, "等待 S 锁 · ('A001', 1)") },
      records: [r1('S1 的 delete-mark · 未提交', 'deleted'), sup()],
      locks: [
        lock('S1', 'r1', 'X,REC_NOT_GAP', 'uk'),
        lock('S1', 'r1', 'X,REC_NOT_GAP', 'pk'),
        lock('S2', 'r1', 'S', 'uk', 'waiting'),
        lock('S3', 'r1', 'S', 'uk', 'waiting')
      ]
    },
    {
      title: 'S1 · COMMIT：两把 S 锁到手，死结形成',
      text: 'S1 提交，X 锁释放，S2 和 S3 都拿到了旧记录上的 S 锁。但 <code>INSERT</code> 还要取得 X 记录锁；现在它们互相被对方的 S 锁挡住，谁也无法前进 —— 环形等待。',
      tone: 'wait',
      s: { S1: S.done(3), S2: S.waiting(1, '拿到 S 锁，等待 X 记录锁'), S3: S.waiting(1, '拿到 S 锁，等待 X 记录锁') },
      records: [r1('delete-mark · 已提交 · 等待 purge', 'deleted'), sup()],
      locks: [
        lock('S2', 'r1', 'S', 'uk'),
        lock('S3', 'r1', 'S', 'uk'),
        lock('S2', 'r1', 'X,REC_NOT_GAP', 'uk', 'waiting'),
        lock('S3', 'r1', 'X,REC_NOT_GAP', 'uk', 'waiting')
      ]
    },
    {
      title: '死锁检测：S3 被选为牺牲者',
      text: 'InnoDB 检测到环，回滚其中一方。这里 S3 成为牺牲者：收到 1213，它的 S 锁和 X 等待一并释放；S2 随即取得 X 记录锁，<code>INSERT</code> 成功（id=2、status=2）。',
      tone: 'danger',
      s: { S1: S.done(3), S2: S.active(2), S3: S.error(1, ERR_1213, '1213 · 已回滚') },
      records: [r1('delete-mark · 已提交 · 等待 purge', 'deleted'), r2(2, 'S2 新行 · 未提交', 'new'), sup()],
      locks: [lock('S2', 'r1', 'S', 'uk'), lock('S2', 'r1', 'X,REC_NOT_GAP', 'uk')]
    },
    {
      title: 'S2 · COMMIT：只有一个赢家',
      text: 'S2 提交后，查询可见的只有它插入的 id=2。线上这类竞争不只表现为 1062：死锁时是 1213，锁等待超时是 1205。同一个根因，三种报错。',
      tone: 'neutral',
      s: { S1: S.done(3), S2: S.done(3), S3: S.error(1, ERR_1213, '1213 · 已回滚') },
      records: [r1('delete-mark · 已提交 · 等待 purge', 'deleted'), r2(2, '有效记录 · S2 的行'), sup()],
      locks: []
    }
  ]
};

/* ------------------------------------------------------------------ */
/* 预设三：placeholder —— FOR UPDATE 占位，行存在 / 不存在               */
/* ------------------------------------------------------------------ */

const forUpdateExists = {
  id: 'for-update-exists',
  tab: 'FOR UPDATE · 行存在',
  name: 'FOR UPDATE 占位：行存在时有效',
  blurb: 'T1 用 FOR UPDATE 锁住已存在的 A001；T2 的 FOR UPDATE 等待。T1 删增提交后，T2 接手。',
  sessions: [
    { id: 'T1', lines: [BEGIN, SEL_A001, DEL_A001, insA001(1), COMMIT] },
    { id: 'T2', lines: [BEGIN, SEL_A001, DEL_A001, insA001(2), COMMIT] }
  ],
  steps: [
    {
      title: '起点：这次先 FOR UPDATE',
      text: '同样的起点。T1 不直接 <code>DELETE</code>，而是先用 <code>SELECT … FOR UPDATE</code> 把已存在的 A001 锁住。',
      tone: 'neutral',
      s: { T1: S.idle(), T2: S.idle() },
      records: [r1('有效记录'), sup()],
      locks: []
    },
    {
      title: 'T1 · SELECT … FOR UPDATE：拿到 X 记录锁',
      text: 'A001 确实存在，<code>FOR UPDATE</code> 是当前读，返回 id=1，并拿到一把 <code>X,REC_NOT_GAP</code>。这是 T1 为接下来的删增「占」住的位。',
      tone: 'neutral',
      s: { T1: S.active(2), T2: S.idle() },
      records: [r1('有效记录'), sup()],
      locks: [lock('T1', 'r1', 'X,REC_NOT_GAP', 'uk')]
    },
    {
      title: 'T2 · SELECT … FOR UPDATE：在门外等',
      text: 'T2 也对同一个已存在的键 <code>FOR UPDATE</code>，请求的 X 锁与 T1 冲突，只能等。这里没有 gap 的戏份：行存在，锁的是记录。',
      tone: 'wait',
      s: { T1: S.active(2), T2: S.waiting(1, '等待 X 记录锁 · 被 T1 挡住') },
      records: [r1('有效记录'), sup()],
      locks: [lock('T1', 'r1', 'X,REC_NOT_GAP', 'uk'), lock('T2', 'r1', 'X,REC_NOT_GAP', 'uk', 'waiting')]
    },
    {
      title: 'T1 · DELETE + INSERT：换了一行，锁没松手',
      text: 'T1 删旧行、插新行（id=2）。行换了，但「占位」的锁一直被 T1 持有；T2 仍然在等。',
      tone: 'neutral',
      s: { T1: S.active(4), T2: S.waiting(1, '等待 X 记录锁 · 被 T1 挡住') },
      records: [r1('T1 的 delete-mark · 未提交', 'deleted'), r2(1, 'T1 新行 · 未提交', 'new'), sup()],
      locks: [lock('T1', 'r1', 'X,REC_NOT_GAP', 'uk')]
    },
    {
      title: 'T1 · COMMIT：T2 等到的是一把新行上的锁',
      text: 'T1 提交，T2 的 <code>FOR UPDATE</code> 返回了当前最新的 id=2。它锁住的是这行新记录；接下来 T2 的 DELETE 就删它，INSERT 再接上。',
      tone: 'neutral',
      s: { T1: S.done(5), T2: S.active(2) },
      records: [r1('delete-mark · 已提交 · 等待 purge', 'deleted'), r2(1, '已提交 · T1 的行'), sup()],
      locks: [lock('T2', 'r2', 'X,REC_NOT_GAP', 'uk')]
    },
    {
      title: 'T2 · DELETE + INSERT：删的是 T1 刚插入的行',
      text: 'T2 的 DELETE 影响 1 行，删掉的正是 T1 刚插入的 id=2；随后 INSERT 成功，生成 id=3。自始至终，表里只有一行。',
      tone: 'ok',
      s: { T1: S.done(5), T2: S.active(4) },
      records: [
        r1('delete-mark · 已提交 · 等待 purge', 'deleted'),
        r2(1, 'T2 的 delete-mark · 未提交', 'deleted'),
        r3(2, 'T2 新行 · 未提交', 'new'),
        sup()
      ],
      locks: [lock('T2', 'r2', 'X,REC_NOT_GAP', 'uk')]
    },
    {
      title: 'T2 · COMMIT：占位成功，串行完成',
      text: '没有 1062：行存在时，<code>FOR UPDATE</code> 是一把真正的互斥锁。T1 完整地做完删增，T2 再接手；前提始终是 —— 键对应的行存在。',
      tone: 'ok',
      s: { T1: S.done(5), T2: S.done(5) },
      records: [
        r1('delete-mark · 已提交 · 等待 purge', 'deleted'),
        r2(1, 'T2 的 delete-mark · 未提交', 'deleted'),
        r3(2, '有效记录 · T2 的行'),
        sup()
      ],
      locks: []
    }
  ]
};

const forUpdateMissing = {
  id: 'for-update-missing',
  tab: 'FOR UPDATE · 行不存在',
  name: 'FOR UPDATE 占位：行不存在时失效',
  blurb: 'T1、T2 对不存在的 A005 做 FOR UPDATE，都拿到同一间隙的 X,GAP；随后各自 INSERT，死锁。',
  sessions: [
    { id: 'T1', lines: [BEGIN, SEL_A005, INS_A005, COMMIT] },
    { id: 'T2', lines: [BEGIN, SEL_A005, INS_A005] }
  ],
  steps: [
    {
      title: '起点：A005 还不存在',
      text: '表里只有 A001。接下来两个会话都对一个不存在的键 A005 做 <code>FOR UPDATE</code> —— 它们都觉得自己能占住这个位置。',
      tone: 'neutral',
      s: { T1: S.idle(), T2: S.idle() },
      records: [r1('有效记录'), gap(), sup()],
      locks: []
    },
    {
      title: 'T1 · SELECT … FOR UPDATE：空结果，也有锁',
      text: '查询返回空，但 InnoDB 在 A005 应插入的间隙上加了一把 <code>X,GAP</code> 间隙锁。它不锁任何记录，只锁这段间隙。T1 觉得自己占住了位。',
      tone: 'neutral',
      s: { T1: S.active(2), T2: S.idle() },
      records: [r1('有效记录'), gap(), sup()],
      locks: [lock('T1', 'gap', 'X,GAP', 'uk')]
    },
    {
      title: 'T2 · 同样的 FOR UPDATE：也占位成功',
      text: 'T2 执行同样的语句，也拿到同一间隙上的 <code>X,GAP</code>，而且没有阻塞。间隙锁之间彼此兼容：它不排斥另一个间隙锁，所以不能当互斥量用。',
      tone: 'neutral',
      s: { T1: S.active(2), T2: S.active(2) },
      records: [r1('有效记录'), gap(), sup()],
      locks: [lock('T1', 'gap', 'X,GAP', 'uk'), lock('T2', 'gap', 'X,GAP', 'uk')]
    },
    {
      title: 'T1 · INSERT：插入意向锁撞上间隙锁',
      text: 'T1 真正开始 <code>INSERT</code>，需要插入意向锁；它与 T2 持有的 <code>X,GAP</code> 冲突，T1 开始等待。而 T2 也正准备执行自己的 <code>INSERT</code>。',
      tone: 'wait',
      s: { T1: S.waiting(2, '等待插入意向锁 · 被 T2 的 X,GAP 挡住'), T2: S.active(2) },
      records: [r1('有效记录'), gap(), sup()],
      locks: [lock('T1', 'gap', 'X,GAP', 'uk'), lock('T2', 'gap', 'X,GAP', 'uk')]
    },
    {
      title: 'T2 · INSERT：环形成，1213',
      text: 'T2 的插入意向锁也在等 T1 的间隙锁 —— 成环。InnoDB 选 T2 作为牺牲者回滚：T2 收到 1213，它的 X,GAP 释放；T1 的 INSERT 得以继续，插入 id=2 的 A005。',
      tone: 'danger',
      s: { T1: S.active(3), T2: S.error(2, ERR_1213, '1213 · 已回滚') },
      records: [r1('有效记录'), r5('T1 新行 · 未提交', 'new'), sup()],
      locks: []
    },
    {
      title: 'T1 · COMMIT：先占位的未必赢',
      text: 'T1 提交，A005 最终只有它插入的一行。两个会话都拿到了「占位」的 X,GAP，也都没在占位时被挡住；真正 INSERT 时，才在插入意向锁上互相等待。要独占一个尚不存在的键，需要应用层锁（如 Redis），或直接 INSERT、冲突时重试。',
      tone: 'neutral',
      s: { T1: S.done(4), T2: S.error(2, ERR_1213, '1213 · 已回滚') },
      records: [r1('有效记录'), r5('有效记录 · T1 的行'), sup()],
      locks: []
    }
  ]
};

export const SCENARIOS = {
  main,
  'delete-commit': deleteCommit,
  'delete-rollback': deleteRollback,
  both,
  deadlock,
  'for-update-exists': forUpdateExists,
  'for-update-missing': forUpdateMissing
};

export const PRESETS = {
  conflict: ['main', 'delete-commit', 'delete-rollback', 'both'],
  deadlock: ['deadlock'],
  placeholder: ['for-update-exists', 'for-update-missing']
};
