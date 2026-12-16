<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { PRESETS, SCENARIOS } from './locklab-data.js'

const props = withDefaults(defineProps<{ preset?: string }>(), { preset: 'conflict' })

const scenarioIds = computed(() => PRESETS[props.preset] || PRESETS.conflict)
const scenarioId = ref(scenarioIds.value[0])
const stepIndex = ref(0)
const playing = ref(false)
const rootEl = ref<HTMLElement | null>(null)

const scenarios = computed(() => scenarioIds.value.map((id) => SCENARIOS[id]))
const scenario = computed(() => SCENARIOS[scenarioId.value])
const steps = computed(() => scenario.value.steps)
const step = computed(() => steps.value[stepIndex.value])
const atEnd = computed(() => stepIndex.value >= steps.value.length - 1)

const STATE_LABEL: Record<string, string> = {
  idle: '空闲',
  active: '执行中',
  waiting: '等待锁',
  done: '已提交',
  rolledback: '已回滚',
  error: '报错'
}

function sessionSnap(id: string) {
  return step.value.s[id]
}
function stateLabel(id: string) {
  const snap = sessionSnap(id)
  return snap.label || STATE_LABEL[snap.state] || snap.state
}
function lineStatus(id: string, i: number) {
  const snap = sessionSnap(id)
  if (snap.bad && snap.bad[i]) return 'error'
  if (i < snap.done) return 'done'
  if (i === snap.done && snap.cur) return snap.cur
  return 'todo'
}
function lineOutcome(id: string, i: number, line: { ok?: string }) {
  const snap = sessionSnap(id)
  if (snap.bad && snap.bad[i]) return snap.bad[i]
  if (i < snap.done) return line.ok || ''
  if (i === snap.done && snap.cur) return snap.note || ''
  return ''
}
function isLatest(id: string, i: number) {
  const snap = sessionSnap(id)
  return !snap.cur && i === snap.done - 1
}
function plainTitle(value: string) {
  return value.replace(/<[^>]+>/g, '')
}

function lockKey(l: { owner: string; record: string; mode: string; index: string; status: string }) {
  return [l.owner, l.record, l.mode, l.index, l.status].join('|')
}

const locksByRecord = computed(() => {
  const map: Record<string, any[]> = {}
  for (const l of step.value.locks) {
    if (!map[l.record]) map[l.record] = []
    map[l.record].push(l)
  }
  return map
})

const freshRecords = computed(() => {
  const out = new Set<string>()
  if (stepIndex.value === 0) return out
  const prev = steps.value[stepIndex.value - 1]
  const sig = (r: any) => [r.kind, r.label, r.sub || '', r.note || '', r.tone || ''].join('|')
  const previous = new Map(prev.records.map((r: any) => [r.key, sig(r)]))
  for (const r of step.value.records) {
    if (previous.get(r.key) !== sig(r)) out.add(r.key)
  }
  return out
})

const freshLocks = computed(() => {
  const out = new Set<string>()
  if (stepIndex.value === 0) return out
  const previous = steps.value[stepIndex.value - 1]
  const seen = new Set(previous.locks.map(lockKey))
  for (const l of step.value.locks) {
    const k = lockKey(l)
    if (!seen.has(k)) out.add(k)
  }
  return out
})

let timer: ReturnType<typeof setTimeout> | undefined
let observer: IntersectionObserver | undefined

function clearTimer() {
  if (timer !== undefined) {
    clearTimeout(timer)
    timer = undefined
  }
}

function scheduleNext() {
  clearTimer()
  if (!playing.value) return
  if (stepIndex.value >= steps.value.length - 1) {
    playing.value = false
    return
  }
  const weight = step.value.title.length + step.value.text.length
  const delay = Math.min(9000, Math.max(4200, 2400 + weight * 26))
  timer = setTimeout(() => {
    timer = undefined
    if (!playing.value) return
    if (stepIndex.value < steps.value.length - 1) stepIndex.value += 1
    else playing.value = false
  }, delay)
}

watch([stepIndex, playing, scenarioId], () => {
  if (playing.value) scheduleNext()
  else clearTimer()
})

function stopPlaying() {
  playing.value = false
}

function chooseScenario(id: string) {
  if (id === scenarioId.value) return
  stopPlaying()
  scenarioId.value = id
  stepIndex.value = 0
}

function go(i: number) {
  const target = Math.max(0, Math.min(steps.value.length - 1, i))
  if (target === stepIndex.value) return
  stopPlaying()
  stepIndex.value = target
}
function next() {
  go(stepIndex.value + 1)
}
function prev() {
  go(stepIndex.value - 1)
}
function restart() {
  stopPlaying()
  stepIndex.value = 0
}

function togglePlay() {
  if (playing.value) {
    stopPlaying()
    return
  }
  if (atEnd.value) stepIndex.value = 0
  playing.value = true
}

function onKeydown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    prev()
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    next()
  } else if (e.key === 'Home') {
    e.preventDefault()
    go(0)
  } else if (e.key === 'End') {
    e.preventDefault()
    go(steps.value.length - 1)
  }
}

function onVisibility() {
  if (document.hidden) stopPlaying()
}

onMounted(() => {
  if (typeof IntersectionObserver !== 'undefined' && rootEl.value) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) stopPlaying()
        }
      },
      { threshold: 0.08 }
    )
    observer.observe(rootEl.value)
  }
  document.addEventListener('visibilitychange', onVisibility)
})

onBeforeUnmount(() => {
  clearTimer()
  if (observer) observer.disconnect()
  document.removeEventListener('visibilitychange', onVisibility)
})

watch(
  () => props.preset,
  () => {
    stopPlaying()
    scenarioId.value = scenarioIds.value[0]
    stepIndex.value = 0
  }
)
</script>

<template>
  <section
    ref="rootEl"
    class="locklab"
    :aria-label="'锁观测台：' + scenario.name"
    @keydown="onKeydown"
  >
    <header class="ll-head">
      <div class="ll-brand">
        <span class="ll-beacon" aria-hidden="true"></span>
        <span class="ll-brand-name">锁观测台</span>
        <span class="ll-brand-env">MySQL 8.0.46 · InnoDB · REPEATABLE READ</span>
      </div>
      <p class="ll-blurb">{{ scenario.blurb }}</p>
    </header>

    <div v-if="scenarios.length > 1" class="ll-scenarios" role="group" aria-label="演示场景">
      <button
        v-for="item in scenarios"
        :key="item.id"
        type="button"
        class="ll-scenario"
        :class="{ 'is-active': item.id === scenarioId }"
        :aria-pressed="item.id === scenarioId"
        @click="chooseScenario(item.id)"
      >{{ item.tab }}</button>
    </div>

    <div class="ll-stage">
      <div class="ll-sessions" :style="{ '--ll-cols': scenario.sessions.length }">
        <article
          v-for="session in scenario.sessions"
          :key="session.id"
          class="ll-session"
          :class="'is-' + sessionSnap(session.id).state"
          :data-owner="session.id"
        >
          <header class="ll-session-head">
            <span class="ll-session-id">{{ session.id }}</span>
            <span class="ll-session-state">
              <span class="ll-state-mark" aria-hidden="true"></span>{{ stateLabel(session.id) }}
            </span>
          </header>
          <ol class="ll-lines">
            <li
              v-for="(line, i) in session.lines"
              :key="line.id"
              class="ll-line"
              :class="['is-' + lineStatus(session.id, i), { 'is-latest': isLatest(session.id, i) }]"
            >
              <span class="ll-line-icon" aria-hidden="true">
                <svg v-if="lineStatus(session.id, i) === 'done'" class="ll-ico" viewBox="0 0 16 16">
                  <path d="M3.2 8.3l3 3 6.6-6.8" />
                </svg>
                <svg
                  v-else-if="lineStatus(session.id, i) === 'waiting' || lineStatus(session.id, i) === 'running'"
                  class="ll-ico ll-spin"
                  viewBox="0 0 16 16"
                >
                  <path d="M8 2.2a5.8 5.8 0 1 1-5.6 4.4" />
                </svg>
                <svg v-else-if="lineStatus(session.id, i) === 'error'" class="ll-ico" viewBox="0 0 16 16">
                  <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />
                </svg>
                <span v-else class="ll-todo-dot"></span>
              </span>
              <div class="ll-line-body">
                <code class="ll-sql">{{ line.sql }}</code>
                <p v-if="lineOutcome(session.id, i, line)" class="ll-outcome">{{ lineOutcome(session.id, i, line) }}</p>
              </div>
            </li>
          </ol>
        </article>
      </div>

      <div class="ll-rail" role="group" aria-label="uk_biz_no 唯一索引记录与锁">
        <header class="ll-rail-head">
          <span class="ll-rail-name">uk_biz_no</span>
          <span class="ll-rail-sub">唯一索引 · 按索引序</span>
        </header>
        <TransitionGroup tag="div" class="ll-records" name="ll-rec">
          <article
            v-for="rec in step.records"
            :key="rec.key"
            class="ll-record"
            :class="['kind-' + rec.kind, 'tone-' + rec.tone, { 'is-fresh': freshRecords.has(rec.key) }]"
          >
            <header class="ll-record-head">
              <span class="ll-record-label">{{ rec.label }}</span>
            </header>
            <p v-if="rec.sub" class="ll-record-sub">{{ rec.sub }}</p>
            <p class="ll-record-note">{{ rec.note }}</p>
            <TransitionGroup
              v-if="(locksByRecord[rec.key] || []).length"
              tag="div"
              class="ll-chips"
              name="ll-chip"
            >
              <span
                v-for="lk in locksByRecord[rec.key]"
                :key="lockKey(lk)"
                class="ll-chip"
                :class="{ 'is-waiting': lk.status === 'waiting', 'is-fresh': freshLocks.has(lockKey(lk)) }"
                :data-owner="lk.owner"
              >
                <span class="ll-chip-owner">{{ lk.owner }}</span>
                <span class="ll-chip-mode">{{ lk.mode }}</span>
                <span class="ll-chip-ix">{{ lk.index === 'pk' ? 'PK' : 'UK' }}</span>
                <span v-if="lk.status === 'waiting'" class="ll-chip-wait" aria-hidden="true">
                  <span class="ll-chip-waitdot"></span>等待
                </span>
                <span v-if="lk.status === 'waiting'" class="ll-sr">等待中</span>
              </span>
            </TransitionGroup>
          </article>
        </TransitionGroup>
        <p class="ll-rail-foot">
          <span>只画与本步有关的锁</span>
          <span>X/S 排他/共享 · GAP 仅间隙 · REC_NOT_GAP 仅记录</span>
        </p>
      </div>
    </div>

    <div class="ll-live" aria-live="polite" aria-atomic="true">
      <Transition name="ll-cap" mode="out-in">
        <div :key="stepIndex" class="ll-caption" :data-tone="step.tone">
          <p class="ll-caption-meta">第 {{ stepIndex + 1 }} 步 · 共 {{ steps.length }} 步</p>
          <p class="ll-caption-title" v-html="step.title"></p>
          <p class="ll-caption-text" v-html="step.text"></p>
        </div>
      </Transition>
    </div>

    <footer class="ll-transport">
      <div class="ll-buttons">
        <button type="button" class="ll-iconbtn" aria-label="回到第一步" title="回到第一步" @click="restart">
          <svg class="ll-btn-svg" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5M3.2 2.6v3.2h3.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <button type="button" class="ll-iconbtn" aria-label="上一步" title="上一步" :disabled="stepIndex === 0" @click="prev">
          <svg class="ll-btn-svg" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 3v10M12.5 3.3L5.8 8l6.7 4.7z" fill="currentColor" />
          </svg>
        </button>
        <button type="button" class="ll-play" :aria-label="playing ? '暂停演示' : '播放演示'" :title="playing ? '暂停演示' : '播放演示'" @click="togglePlay">
          <svg v-if="playing" class="ll-btn-svg" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.5 3h2.4v10H4.5zM9.1 3h2.4v10H9.1z" fill="currentColor" />
          </svg>
          <svg v-else class="ll-btn-svg" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M5 3.2v9.6L12.7 8z" fill="currentColor" />
          </svg>
          <span>{{ playing ? '暂停' : '播放' }}</span>
        </button>
        <button type="button" class="ll-iconbtn" aria-label="下一步" title="下一步" :disabled="atEnd" @click="next">
          <svg class="ll-btn-svg" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M12 3v10M3.5 3.3L10.2 8l-6.7 4.7z" fill="currentColor" />
          </svg>
        </button>
      </div>

      <div class="ll-progress" role="group" aria-label="演示步骤">
        <button
          v-for="(item, i) in steps"
          :key="i"
          type="button"
          class="ll-dot"
          :class="{ 'is-current': i === stepIndex, 'is-done': i < stepIndex }"
          :aria-label="'跳到第 ' + (i + 1) + ' 步：' + plainTitle(item.title)"
          :title="plainTitle(item.title)"
          :aria-current="i === stepIndex ? 'step' : undefined"
          @click="go(i)"
        ></button>
      </div>

      <span class="ll-count" aria-hidden="true">{{ stepIndex + 1 }} / {{ steps.length }}</span>
      <span class="ll-keyhint" aria-hidden="true">方向键可逐步</span>
    </footer>
  </section>
</template>

<style scoped>
.locklab {
  --ll-bg: #07110e;
  --ll-surface: #0d1a16;
  --ll-surface-2: #12231d;
  --ll-border: rgba(167, 206, 188, 0.16);
  --ll-border-strong: rgba(167, 206, 188, 0.32);
  --ll-text: #eaf3ed;
  --ll-text-dim: #a9bdb4;
  --ll-text-faint: #80958b;
  --ll-accent: #62cbb4;
  --ll-green: #7ad6a7;
  --ll-red: #ff8e97;
  --ll-amber: #e4b45d;
  --ll-blue: #77bdea;
  --ll-violet: #c596e8;
  --ll-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  position: relative;
  isolation: isolate;
  margin: 22px 0 28px;
  padding: 16px 16px 12px;
  border: 1px solid rgba(131, 193, 169, 0.22);
  border-radius: 16px;
  background:
    radial-gradient(110% 70% at 10% 0%, rgba(48, 111, 92, 0.22), transparent 60%),
    var(--ll-bg);
  color: var(--ll-text);
  font-family: var(--vp-font-family-base);
  font-size: 13px;
  line-height: 1.5;
  text-align: left;
  box-shadow: 0 26px 50px -34px rgba(25, 70, 55, 0.55);
}

.locklab *,
.locklab *::before,
.locklab *::after {
  box-sizing: border-box;
}

.locklab [data-owner="T1"],
.locklab [data-owner="S1"] {
  --ll-owner: var(--ll-amber);
}
.locklab [data-owner="T2"],
.locklab [data-owner="S2"] {
  --ll-owner: var(--ll-blue);
}
.locklab [data-owner="S3"] {
  --ll-owner: var(--ll-violet);
}

.locklab button {
  font-family: inherit;
}
.locklab button:focus-visible {
  outline: 2px solid var(--ll-accent);
  outline-offset: 2px;
}

.ll-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ll-brand {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
}
.ll-beacon {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--ll-accent);
  box-shadow: 0 0 0 3px rgba(98, 203, 180, 0.12);
}
.ll-brand-name {
  color: #f1faf5;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: 0.04em;
}
.ll-brand-env {
  color: var(--ll-text-faint);
  font-family: var(--ll-mono);
  font-size: 10px;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
.ll-blurb {
  margin: 0;
  color: var(--ll-text-dim);
  font-size: 12.5px;
  line-height: 1.55;
}

.ll-scenarios {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}
.ll-scenario {
  appearance: none;
  border: 1px solid var(--ll-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ll-text-dim);
  font-size: 12.5px;
  line-height: 1.3;
  padding: 4px 10px;
  cursor: pointer;
  transition: color 0.16s ease, border-color 0.16s ease, background-color 0.16s ease;
}
.ll-scenario:not(.is-active):hover {
  color: var(--ll-text);
  border-color: var(--ll-border-strong);
}
.ll-scenario.is-active {
  border-color: var(--ll-accent);
  background: var(--ll-accent);
  color: #04130d;
  font-weight: 650;
}

.ll-stage {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 12px;
}

.ll-sessions {
  display: grid;
  grid-template-columns: repeat(var(--ll-cols, 2), minmax(0, 1fr));
  gap: 8px;
}
.ll-session {
  min-width: 0;
  padding: 9px 11px 10px;
  border: 1px solid var(--ll-border);
  border-radius: 11px;
  background: rgba(14, 27, 23, 0.78);
  transition: border-color 0.28s ease, background-color 0.28s ease;
}
.ll-session.is-waiting {
  border-color: color-mix(in srgb, var(--ll-owner) 48%, transparent);
  background: color-mix(in srgb, var(--ll-owner) 5%, var(--ll-bg));
}
.ll-session.is-error {
  border-color: rgba(255, 142, 151, 0.42);
  background: rgba(255, 142, 151, 0.035);
}
.ll-session-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}
.ll-session-id {
  flex: none;
  padding: 1px 6px;
  border: 1px solid color-mix(in srgb, var(--ll-owner) 42%, transparent);
  border-radius: 5px;
  background: color-mix(in srgb, var(--ll-owner) 12%, transparent);
  color: var(--ll-owner);
  font-family: var(--ll-mono);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.5;
  letter-spacing: 0.04em;
}
.ll-session-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ll-text-faint);
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
}
.ll-state-mark {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: currentColor;
}
.ll-session.is-active .ll-session-state {
  color: var(--ll-accent);
}
.ll-session.is-waiting .ll-session-state {
  color: var(--ll-owner);
}
.ll-session.is-waiting .ll-state-mark {
  animation: ll-breathe 1.5s ease-in-out infinite;
}
.ll-session.is-error .ll-session-state {
  color: var(--ll-red);
}
.ll-session.is-done .ll-session-state,
.ll-session.is-rolledback .ll-session-state {
  color: var(--ll-text-dim);
}

.ll-lines {
  margin: 0;
  padding: 0;
  list-style: none;
}
.ll-line {
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr);
  gap: 6px;
  align-items: start;
  padding: 3px 5px 3px 1px;
  border-radius: 6px;
  transition: background-color 0.25s ease, opacity 0.25s ease;
}
.ll-line + .ll-line {
  margin-top: 1px;
}
.ll-line.is-todo {
  opacity: 0.55;
}
.ll-line.is-done .ll-line-icon {
  color: var(--ll-green);
}
.ll-line.is-done .ll-sql {
  color: #b7c9c0;
}
.ll-line.is-latest {
  background: rgba(98, 203, 180, 0.06);
}
.ll-line.is-waiting {
  background: color-mix(in srgb, var(--ll-owner) 9%, transparent);
}
.ll-line.is-error {
  background: rgba(255, 142, 151, 0.08);
}
.ll-line.is-running {
  background: rgba(98, 203, 180, 0.07);
}
.ll-line.is-waiting .ll-line-icon {
  color: var(--ll-owner);
}
.ll-line.is-error .ll-line-icon {
  color: var(--ll-red);
}
.ll-line.is-running .ll-line-icon {
  color: var(--ll-accent);
}
.ll-line-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 18px;
  color: var(--ll-text-faint);
}
.ll-ico {
  width: 11px;
  height: 11px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ll-spin {
  animation: ll-rotate 1.4s linear infinite;
  transform-origin: 50% 50%;
}
.ll-todo-dot {
  display: block;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.65;
}
.ll-line-body {
  min-width: 0;
}
.ll-sql {
  display: block;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--ll-text);
  font-family: var(--ll-mono);
  font-size: 11.5px;
  font-weight: 400;
  line-height: 1.55;
  letter-spacing: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ll-outcome {
  margin: 1px 0 0;
  color: var(--ll-text-faint);
  font-size: 11px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.ll-line.is-done .ll-outcome {
  color: #8ca297;
}
.ll-line.is-waiting .ll-outcome {
  color: var(--ll-owner);
}
.ll-line.is-error .ll-outcome {
  color: var(--ll-red);
}
.ll-line.is-running .ll-outcome {
  color: var(--ll-accent);
}

.ll-rail {
  padding-top: 10px;
  border-top: 1px solid var(--ll-border);
}
.ll-rail-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 7px;
}
.ll-rail-name {
  color: var(--ll-accent);
  font-family: var(--ll-mono);
  font-size: 12px;
  font-weight: 600;
}
.ll-rail-sub {
  color: var(--ll-text-faint);
  font-size: 11px;
}
.ll-records {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  gap: 8px;
}
.ll-record {
  position: relative;
  flex: 1 1 150px;
  min-width: 0;
  padding: 8px 9px 9px;
  border: 1px solid var(--ll-border);
  border-radius: 10px;
  background: rgba(18, 34, 29, 0.62);
  transition: border-color 0.28s ease, background-color 0.28s ease;
}
.ll-record.kind-supremum {
  flex: 0 1 128px;
  border-style: dashed;
  border-color: rgba(167, 206, 188, 0.16);
  background: transparent;
}
.ll-record.kind-gap {
  flex: 1 1 150px;
  border-style: dashed;
  border-color: rgba(228, 180, 93, 0.32);
  background: rgba(228, 180, 93, 0.035);
}
.ll-record.tone-deleted {
  border-color: rgba(255, 142, 151, 0.26);
  background: rgba(255, 142, 151, 0.032);
}
.ll-record.tone-new {
  border-color: rgba(122, 214, 167, 0.4);
  background: rgba(122, 214, 167, 0.055);
}
.ll-record-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}
.ll-record-label {
  color: var(--ll-text);
  font-family: var(--ll-mono);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
}
.ll-record-label::before {
  content: "";
  display: inline-block;
  width: 5px;
  height: 5px;
  margin-right: 6px;
  border-radius: 1px;
  background: var(--ll-text-faint);
  vertical-align: 2px;
}
.ll-record.tone-deleted .ll-record-label {
  color: #c5b2b3;
  text-decoration: line-through;
  text-decoration-color: rgba(255, 142, 151, 0.55);
}
.ll-record.tone-deleted .ll-record-label::before {
  background: rgba(255, 142, 151, 0.65);
}
.ll-record.tone-new .ll-record-label::before {
  background: var(--ll-green);
}
.ll-record.kind-gap .ll-record-label::before {
  background: var(--ll-amber);
}
.ll-record.kind-supremum .ll-record-label {
  color: var(--ll-text-faint);
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0;
}
.ll-record.kind-supremum .ll-record-label::before {
  opacity: 0.45;
}
.ll-record.kind-gap .ll-record-label {
  color: var(--ll-text-dim);
  font-size: 12px;
  font-weight: 500;
}
.ll-record-sub {
  margin: 2px 0 0;
  color: var(--ll-text-faint);
  font-family: var(--ll-mono);
  font-size: 10.5px;
  line-height: 1.5;
}
.ll-record-note {
  margin: 4px 0 0;
  color: var(--ll-text-dim);
  font-size: 11px;
  line-height: 1.45;
  text-wrap: pretty;
}
.ll-record.tone-deleted .ll-record-note {
  color: #daa9ad;
}
.ll-record.tone-new .ll-record-note {
  color: var(--ll-green);
}
.ll-record.kind-gap .ll-record-note {
  color: var(--ll-amber);
}

.ll-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 7px;
}
.ll-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 1px 5px 1px 4px;
  border: 1px solid color-mix(in srgb, var(--ll-owner) 42%, transparent);
  border-radius: 5px;
  background: color-mix(in srgb, var(--ll-owner) 11%, transparent);
  color: var(--ll-text);
  font-family: var(--ll-mono);
  font-size: 10px;
  line-height: 1.55;
  white-space: nowrap;
}
.ll-chip-owner {
  color: var(--ll-owner);
  font-weight: 700;
}
.ll-chip-ix {
  padding-left: 4px;
  border-left: 1px solid color-mix(in srgb, var(--ll-owner) 30%, transparent);
  color: var(--ll-text-dim);
  font-size: 9px;
  letter-spacing: 0.02em;
}
.ll-chip.is-waiting {
  border-style: dashed;
  background: transparent;
}
.ll-chip.is-waiting .ll-chip-mode {
  color: var(--ll-owner);
}
.ll-chip-wait {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--ll-owner);
  font-size: 9px;
  line-height: 1;
}
.ll-chip-waitdot {
  width: 4px;
  height: 4px;
  flex: none;
  border-radius: 50%;
  background: var(--ll-owner);
  animation: ll-breathe 1.5s ease-in-out infinite;
}

.ll-rail-foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 10px;
  margin: 8px 0 0;
  color: var(--ll-text-faint);
  font-size: 10px;
  line-height: 1.5;
}

.ll-live {
  margin-top: 13px;
}
.ll-caption {
  padding: 11px 13px 12px;
  border: 1px solid rgba(98, 203, 180, 0.28);
  border-radius: 12px;
  background: linear-gradient(180deg, rgba(49, 112, 97, 0.27), rgba(21, 52, 44, 0.42));
  transition: border-color 0.25s ease, background-color 0.25s ease;
}
.ll-caption[data-tone="wait"] {
  border-color: rgba(228, 180, 93, 0.36);
  background: linear-gradient(180deg, rgba(120, 94, 38, 0.25), rgba(48, 42, 24, 0.35));
}
.ll-caption[data-tone="danger"] {
  border-color: rgba(255, 142, 151, 0.4);
  background: linear-gradient(180deg, rgba(120, 54, 61, 0.3), rgba(52, 26, 30, 0.42));
}
.ll-caption[data-tone="ok"] {
  border-color: rgba(122, 214, 167, 0.35);
  background: linear-gradient(180deg, rgba(43, 104, 79, 0.3), rgba(22, 49, 38, 0.42));
}
.ll-caption-meta {
  margin: 0;
  color: var(--ll-text-faint);
  font-family: var(--ll-mono);
  font-size: 10px;
  line-height: 1.5;
  letter-spacing: 0.04em;
}
.ll-caption-title {
  margin: 4px 0 0;
  color: #f4fbf7;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.45;
  letter-spacing: 0.005em;
  text-wrap: balance;
}
.ll-caption-text {
  margin: 5px 0 0;
  color: #c9dcd3;
  font-size: 13.5px;
  line-height: 1.75;
  text-wrap: pretty;
}
.ll-caption-text :deep(code) {
  padding: 1px 5px;
  border: 1px solid rgba(167, 206, 188, 0.15);
  border-radius: 5px;
  background: rgba(3, 12, 10, 0.5);
  color: #dbefe5;
  font-family: var(--ll-mono);
  font-size: 0.88em;
  font-weight: 400;
}
.ll-caption-title :deep(code) {
  font-family: var(--ll-mono);
  font-size: 0.9em;
}

.ll-transport {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-top: 11px;
  padding-top: 10px;
  border-top: 1px solid var(--ll-border);
}
.ll-buttons {
  display: flex;
  align-items: center;
  gap: 3px;
}
.ll-iconbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--ll-border);
  border-radius: 50%;
  background: transparent;
  color: var(--ll-text-dim);
  cursor: pointer;
  transition: color 0.16s ease, background-color 0.16s ease, border-color 0.16s ease;
}
.ll-iconbtn:hover:not(:disabled) {
  border-color: var(--ll-border-strong);
  background: rgba(167, 206, 188, 0.07);
  color: var(--ll-text);
}
.ll-iconbtn:disabled {
  cursor: default;
  opacity: 0.3;
}
.ll-play {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  margin: 0 2px;
  padding: 0 11px 0 9px;
  border: 0;
  border-radius: 999px;
  background: var(--ll-accent);
  color: #04130d;
  cursor: pointer;
  font-size: 12px;
  font-weight: 650;
  line-height: 1;
  transition: filter 0.16s ease;
}
.ll-play:hover {
  filter: brightness(1.08);
}
.ll-btn-svg {
  width: 14px;
  height: 14px;
  flex: none;
}

.ll-progress {
  display: flex;
  align-items: center;
  gap: 1px;
  margin-left: auto;
}
.ll-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
}
.ll-dot::before {
  content: "";
  display: block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ll-border-strong);
  transition: width 0.2s ease, background-color 0.2s ease;
}
.ll-dot.is-done::before {
  background: rgba(98, 203, 180, 0.5);
}
.ll-dot.is-current::before {
  width: 16px;
  border-radius: 999px;
  background: var(--ll-accent);
}
.ll-count {
  color: var(--ll-text-dim);
  font-family: var(--ll-mono);
  font-size: 11px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ll-keyhint {
  margin-left: -4px;
  color: var(--ll-text-faint);
  font-size: 10px;
  line-height: 1.4;
  white-space: nowrap;
}
.ll-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.ll-record.is-fresh {
  --ll-fresh: rgba(98, 203, 180, 0.42);
  animation: ll-fresh 1.3s cubic-bezier(0.16, 1, 0.3, 1);
}
.ll-record.tone-new.is-fresh {
  --ll-fresh: rgba(122, 214, 167, 0.5);
}
.ll-record.tone-deleted.is-fresh {
  --ll-fresh: rgba(255, 142, 151, 0.36);
}
.ll-chip.is-fresh {
  animation: ll-chip-fresh 0.9s ease-out;
}

.ll-rec-enter-active,
.ll-rec-leave-active {
  transition: opacity 0.22s ease, transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}
.ll-rec-enter-from {
  opacity: 0;
  transform: translateY(6px);
}
.ll-rec-leave-to {
  opacity: 0;
  transform: scale(0.97);
}
.ll-rec-move {
  transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1);
}
.ll-chip-enter-active,
.ll-chip-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.ll-chip-enter-from,
.ll-chip-leave-to {
  opacity: 0;
  transform: translateY(2px) scale(0.96);
}
.ll-chip-move {
  transition: transform 0.2s ease;
}
.ll-cap-enter-active,
.ll-cap-leave-active {
  transition: opacity 0.16s ease, transform 0.16s ease;
}
.ll-cap-enter-from {
  opacity: 0;
  transform: translateY(4px);
}
.ll-cap-leave-to {
  opacity: 0;
  transform: translateY(-2px);
}

@keyframes ll-fresh {
  0% {
    box-shadow: 0 0 0 0 var(--ll-fresh);
  }
  100% {
    box-shadow: 0 0 0 7px transparent;
  }
}
@keyframes ll-chip-fresh {
  0% {
    background-color: color-mix(in srgb, var(--ll-owner) 34%, transparent);
  }
  100% {
    background-color: color-mix(in srgb, var(--ll-owner) 11%, transparent);
  }
}
@keyframes ll-breathe {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
@keyframes ll-rotate {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 639px) {
  .locklab {
    margin: 18px 0 24px;
    padding: 13px 12px 10px;
    border-radius: 14px;
  }
  .ll-sessions {
    grid-template-columns: 1fr !important;
  }
  .ll-session {
    padding: 8px 10px 9px;
  }
  .ll-brand-env {
    white-space: normal;
  }
  .ll-caption-title {
    font-size: 15.5px;
  }
  .ll-caption-text {
    font-size: 13px;
  }
  .ll-keyhint {
    display: none;
  }
  .ll-progress {
    order: 5;
    flex-basis: 100%;
    margin-left: 0;
  }
  .ll-count {
    margin-left: auto;
  }
  .ll-record.kind-supremum {
    flex-basis: 112px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ll-rec-enter-from,
  .ll-rec-leave-to,
  .ll-chip-enter-from,
  .ll-chip-leave-to,
  .ll-cap-enter-from,
  .ll-cap-leave-to {
    transform: none;
  }
  .ll-rec-move,
  .ll-chip-move {
    transition: none;
  }
  .ll-record.is-fresh {
    animation: none;
    border-color: var(--ll-border-strong);
  }
  .ll-chip.is-fresh {
    animation: none;
  }
  .ll-spin,
  .ll-session.is-waiting .ll-state-mark,
  .ll-chip-waitdot {
    animation: none;
  }
}
</style>
