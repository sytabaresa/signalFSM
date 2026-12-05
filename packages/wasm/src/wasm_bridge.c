#include <stdbool.h>
#include <stdint.h>
#include "signalfsm.h"

#define WASM_EXPORT(name) __attribute__((export_name(name)))
#define WASM_IMPORT(mod, name) __attribute__((import_module(mod), import_name(name)))

/* --- Host imports implemented in JS/Browser --- */
WASM_IMPORT("env", "host_guard")
extern uint32_t host_guard(uint32_t guard_id, uint32_t fsm_id, uint32_t ev, uint32_t arg);

WASM_IMPORT("env", "host_action")
extern void host_action(uint32_t action_id, uint32_t fsm_id, uint32_t ev, uint32_t arg);

WASM_IMPORT("env", "host_effect")
extern void host_effect(uint32_t effect_id);

/* --- Simple bump allocator over growable Wasm linear memory --- */
extern unsigned char __heap_base;
static uintptr_t heap_ptr = 0u;

static void ensure_heap_init(void) {
  if (heap_ptr == 0u) {
    heap_ptr = ((uintptr_t)&__heap_base + 7u) & ~(uintptr_t)7u;
  }
}

WASM_EXPORT("wasm_alloc")
void *wasm_alloc(uint32_t bytes) {
  ensure_heap_init();
  uint32_t aligned = (bytes + 7u) & ~7u;
  uintptr_t ptr = heap_ptr;
  uintptr_t next = ptr + aligned;
  uintptr_t current_bytes = (uintptr_t)__builtin_wasm_memory_size(0) * 65536u;
  if (next > current_bytes) {
    uintptr_t needed = (next - current_bytes + 65535u) / 65536u;
    if (__builtin_wasm_memory_grow(0, (int32_t)needed) == -1) {
      return NULL;
    }
  }
  heap_ptr = next;
  return (void *)ptr;
}

/* --- Multi-word Bitset Signal Engine Bridge (lifts 32/64 limit) --- */

static void wasm_effect_trampoline(void *ud) {
  host_effect((uint32_t)(uintptr_t)ud);
}

WASM_EXPORT("wasm_rt_create")
SfsmRuntime *wasm_rt_create(uint16_t word_count) {
  SfsmRuntime *rt = (SfsmRuntime *)wasm_alloc((uint32_t)sizeof(SfsmRuntime));
  uint32_t cap = (uint32_t)word_count * 32u;
  uint32_t *dirty = (uint32_t *)wasm_alloc((uint32_t)word_count * 4u);
  uint32_t *active = (uint32_t *)wasm_alloc((uint32_t)word_count * 4u);
  SfsmEffectFn *effects = (SfsmEffectFn *)wasm_alloc(cap * (uint32_t)sizeof(SfsmEffectFn));
  void **uds = (void **)wasm_alloc(cap * (uint32_t)sizeof(void *));
  if (!rt || !dirty || !active || !effects || !uds) return NULL;
  sfsm_rt_init(rt, dirty, active, effects, uds, word_count);
  return rt;
}

WASM_EXPORT("wasm_effect_reg")
int32_t wasm_effect_reg(SfsmRuntime *rt, uint32_t js_effect_id) {
  return sfsm_effect_reg(rt, wasm_effect_trampoline, (void *)(uintptr_t)js_effect_id);
}

WASM_EXPORT("wasm_effect_unreg")
void wasm_effect_unreg(SfsmRuntime *rt, uint16_t effect_id) {
  sfsm_effect_unreg(rt, effect_id);
}

WASM_EXPORT("wasm_effect_run")
void wasm_effect_run(SfsmRuntime *rt, uint16_t effect_id) {
  sfsm_effect_run(rt, effect_id);
}

WASM_EXPORT("wasm_batch_enter")
void wasm_batch_enter(SfsmRuntime *rt) {
  sfsm_batch_enter(rt);
}

WASM_EXPORT("wasm_batch_exit")
void wasm_batch_exit(SfsmRuntime *rt) {
  sfsm_batch_exit(rt);
}

WASM_EXPORT("wasm_sig_create")
SfsmSignal *wasm_sig_create(uint16_t word_count, uint32_t initial) {
  SfsmSignal *sig = (SfsmSignal *)wasm_alloc((uint32_t)sizeof(SfsmSignal));
  uint32_t *subs = (uint32_t *)wasm_alloc((uint32_t)word_count * 4u);
  if (!sig || !subs) return NULL;
  sfsm_sig_init(sig, (uintptr_t)initial, subs, word_count);
  return sig;
}

WASM_EXPORT("wasm_sig_get")
uint32_t wasm_sig_get(SfsmSignal *sig, SfsmRuntime *rt) {
  return (uint32_t)sfsm_sig_get(sig, rt);
}

WASM_EXPORT("wasm_sig_peek")
uint32_t wasm_sig_peek(const SfsmSignal *sig) {
  return (uint32_t)sfsm_sig_peek(sig);
}

WASM_EXPORT("wasm_sig_set")
void wasm_sig_set(SfsmSignal *sig, SfsmRuntime *rt, uint32_t next) {
  sfsm_sig_set(sig, rt, (uintptr_t)next);
}

/* --- Wasm CSR State Machine --- */

typedef struct {
  uint16_t event;
  uint16_t target;
  uint32_t guard_id;  /* 0 = none */
  uint32_t action_id; /* 0 = none */
} WasmEdge;

typedef struct {
  uint16_t edge_start;
  uint16_t edge_count;
  uint8_t  flags;
} WasmState;

typedef struct {
  WasmState *states;
  WasmEdge  *edges;
  uint16_t   state_count;
  uint16_t   edge_count;
  uint16_t   initial;
} WasmDef;

typedef struct {
  const WasmDef *def;
  SfsmRuntime   *rt;
  SfsmSignal    *sig_current;
  uint32_t       fsm_id;
  uint16_t       current;
  uint16_t       epoch;
  uint8_t        disposed;
} WasmFsm;

WASM_EXPORT("wasm_def_create")
WasmDef *wasm_def_create(uint16_t state_count, uint16_t edge_count, uint16_t initial) {
  WasmDef *def = (WasmDef *)wasm_alloc((uint32_t)sizeof(WasmDef));
  WasmState *states = (WasmState *)wasm_alloc((uint32_t)state_count * (uint32_t)sizeof(WasmState));
  WasmEdge *edges = (WasmEdge *)wasm_alloc((uint32_t)(edge_count ? edge_count : 1u) * (uint32_t)sizeof(WasmEdge));
  if (!def || !states || !edges) return NULL;
  def->states = states;
  def->edges = edges;
  def->state_count = state_count;
  def->edge_count = edge_count;
  def->initial = initial;
  return def;
}

WASM_EXPORT("wasm_def_set_state")
void wasm_def_set_state(WasmDef *def, uint16_t idx, uint16_t edge_start, uint16_t edge_count, uint8_t flags) {
  if (!def || idx >= def->state_count) return;
  def->states[idx].edge_start = edge_start;
  def->states[idx].edge_count = edge_count;
  def->states[idx].flags = flags;
}

WASM_EXPORT("wasm_def_set_edge")
void wasm_def_set_edge(WasmDef *def, uint16_t idx, uint16_t event, uint16_t target, uint32_t guard_id, uint32_t action_id) {
  if (!def || idx >= def->edge_count) return;
  def->edges[idx].event = event;
  def->edges[idx].target = target;
  def->edges[idx].guard_id = guard_id;
  def->edges[idx].action_id = action_id;
}

static void wasm_enter(WasmFsm *fsm, uint16_t target, uint16_t ev, uint32_t arg) {
  uint16_t next = target;
  uint16_t steps = 0u;
  for (;;) {
    fsm->current = next;
    fsm->epoch++;
    if (fsm->sig_current) {
      sfsm_sig_set(fsm->sig_current, fsm->rt, (uintptr_t)next);
    }
    const WasmState *st = &fsm->def->states[next];
    if (st->flags & SFSM_FLAG_HAS_IMMEDIATE) {
      bool moved = false;
      for (uint16_t i = 0; i < st->edge_count; i++) {
        const WasmEdge *imm = &fsm->def->edges[st->edge_start + i];
        if (
          imm->event == SFSM_EV_IMMEDIATE &&
          (!imm->guard_id || host_guard(imm->guard_id, fsm->fsm_id, ev, arg))
        ) {
          if (++steps > SFSM_MAX_IMM_STEPS) return;
          if (imm->action_id) host_action(imm->action_id, fsm->fsm_id, ev, arg);
          next = imm->target;
          moved = true;
          break;
        }
      }
      if (moved) continue;
    }
    break;
  }
}

WASM_EXPORT("wasm_fsm_create")
WasmFsm *wasm_fsm_create(const WasmDef *def, SfsmRuntime *rt, SfsmSignal *sig_current, uint32_t fsm_id) {
  WasmFsm *fsm = (WasmFsm *)wasm_alloc((uint32_t)sizeof(WasmFsm));
  if (!fsm) return NULL;
  fsm->def = def;
  fsm->rt = rt;
  fsm->sig_current = sig_current;
  fsm->fsm_id = fsm_id;
  fsm->current = def->initial;
  fsm->epoch = 0u;
  fsm->disposed = 0u;
  if (rt) sfsm_batch_enter(rt);
  wasm_enter(fsm, def->initial, SFSM_EV_NONE, 0u);
  if (rt) sfsm_batch_exit(rt);
  return fsm;
}

WASM_EXPORT("wasm_fsm_send")
uint32_t wasm_fsm_send(WasmFsm *fsm, uint16_t ev, uint32_t arg) {
  if (!fsm || fsm->disposed || fsm->current >= fsm->def->state_count) return 0u;
  const WasmState *st = &fsm->def->states[fsm->current];
  for (uint16_t i = 0; i < st->edge_count; i++) {
    const WasmEdge *e = &fsm->def->edges[st->edge_start + i];
    if (e->event == ev && (!e->guard_id || host_guard(e->guard_id, fsm->fsm_id, ev, arg))) {
      if (fsm->rt) sfsm_batch_enter(fsm->rt);
      if (e->action_id) host_action(e->action_id, fsm->fsm_id, ev, arg);
      wasm_enter(fsm, e->target, ev, arg);
      if (fsm->rt) sfsm_batch_exit(fsm->rt);
      return 1u;
    }
  }
  return 0u;
}

WASM_EXPORT("wasm_fsm_resolve")
uint32_t wasm_fsm_resolve(WasmFsm *fsm, uint16_t expected_epoch, uint16_t ev, uint32_t arg) {
  if (!fsm || fsm->disposed || fsm->epoch != expected_epoch) return 0u;
  return wasm_fsm_send(fsm, ev, arg);
}

WASM_EXPORT("wasm_fsm_current")
uint16_t wasm_fsm_current(const WasmFsm *fsm) {
  return fsm->current;
}

WASM_EXPORT("wasm_fsm_epoch")
uint16_t wasm_fsm_epoch(const WasmFsm *fsm) {
  return fsm->epoch;
}

WASM_EXPORT("wasm_fsm_is_final")
uint32_t wasm_fsm_is_final(const WasmFsm *fsm) {
  if (!fsm || fsm->current >= fsm->def->state_count) return 0u;
  return (fsm->def->states[fsm->current].flags & SFSM_FLAG_FINAL) != 0u ? 1u : 0u;
}

WASM_EXPORT("wasm_fsm_dispose")
void wasm_fsm_dispose(WasmFsm *fsm) {
  if (!fsm || fsm->disposed) return;
  fsm->disposed = 1u;
  fsm->epoch++;
}

