#include <assert.h>
#include <stdio.h>
#include "signalfsm.h"

/* --- Test 1: CSR Machine, Guards, In-Place Context, Immediate Chains --- */
enum { ST_IDLE = 0, ST_CHECK, ST_ACTIVE, ST_DONE };
enum { EV_START = 1, EV_FINISH = 2, EV_DONE = 10 };

typedef struct {
  int count;
  int entered;
  int exited;
} CounterCtx;

static bool guard_positive(const void *c, SfsmEventId ev, uintptr_t arg) {
  (void)c;
  (void)ev;
  return (int)arg > 0;
}

static void act_add(void *c, SfsmEventId ev, uintptr_t arg) {
  (void)ev;
  CounterCtx *ctx = (CounterCtx *)c;
  ctx->count += (int)arg;
}

static bool guard_over_10(const void *c, SfsmEventId ev, uintptr_t arg) {
  (void)ev;
  (void)arg;
  return ((const CounterCtx *)c)->count >= 10;
}

static void on_enter_hook(Sfsm *fsm, SfsmStateId s, SfsmEventId ev, uintptr_t arg) {
  (void)s;
  (void)ev;
  (void)arg;
  ((CounterCtx *)fsm->ctx)->entered++;
}

static void on_exit_hook(Sfsm *fsm, SfsmStateId s, SfsmEventId ev, uintptr_t arg) {
  (void)s;
  (void)ev;
  (void)arg;
  ((CounterCtx *)fsm->ctx)->exited++;
}

static void test_csr_fsm_and_immediate(void) {
  static const SfsmTransition edges[] = {
    { EV_START, ST_CHECK, guard_positive, act_add },
    { SFSM_EV_IMMEDIATE, ST_ACTIVE, guard_over_10, NULL },
    { EV_FINISH, ST_DONE, NULL, NULL },
    { EV_FINISH, ST_DONE, NULL, NULL },
  };
  static const SfsmState states[] = {
    { 0, 1, 0u, on_enter_hook, on_exit_hook },
    { 1, 2, SFSM_FLAG_HAS_IMMEDIATE, on_enter_hook, on_exit_hook },
    { 3, 1, 0u, on_enter_hook, on_exit_hook },
    { 0, 0, SFSM_FLAG_FINAL, on_enter_hook, on_exit_hook },
  };
  static const SfsmDef def = { states, 4, edges, 4, ST_IDLE, EV_DONE, 0xFFFCu };

  CounterCtx ctx = { 0, 0, 0 };
  Sfsm fsm;
  sfsm_init(&fsm, &def, &ctx, NULL);
  assert(fsm.current == ST_IDLE);
  assert(!sfsm_is_final(&fsm));

  /* Guard rejects arg <= 0 */
  assert(!sfsm_send(&fsm, EV_START, 0));
  assert(fsm.current == ST_IDLE);

  /* Transition to CHECK (count = 5 -> immediate guard fails, stays in CHECK) */
  assert(sfsm_send(&fsm, EV_START, 5));
  assert(fsm.current == ST_CHECK);

  /* Transition from CHECK -> DONE */
  assert(sfsm_send(&fsm, EV_FINISH, 0));
  assert(fsm.current == ST_DONE);
  assert(sfsm_is_final(&fsm));

  /* Re-init and jump IDLE -> CHECK -> ACTIVE synchronously via immediate */
  CounterCtx ctx2 = { 0, 0, 0 };
  sfsm_init(&fsm, &def, &ctx2, NULL);
  uint16_t e0 = fsm.epoch;
  assert(sfsm_send(&fsm, EV_START, 12));
  assert(fsm.current == ST_ACTIVE);
  assert(ctx2.count == 12);

  /* Stale epoch resolution is discarded */
  assert(!sfsm_resolve(&fsm, e0, EV_FINISH, 0));
  assert(fsm.current == ST_ACTIVE);

  /* Matching epoch succeeds */
  assert(sfsm_resolve(&fsm, fsm.epoch, EV_FINISH, 0));
  assert(fsm.current == ST_DONE);
  sfsm_dispose(&fsm);
}

/* --- Test 2: Multi-Word Bitset Signals (>64 Subscribers, Diamond Batching) --- */
#define TEST_WORDS 4u /* 128 subscribers: lifts 32/64 limit */

static int g_hits[128];
static int g_total_runs = 0;
static SfsmSignal g_sig_a;
static SfsmSignal g_sig_b;
static SfsmRuntime g_rt;

static void subscriber_cb(void *ud) {
  uintptr_t idx = (uintptr_t)ud;
  uintptr_t a = sfsm_sig_get(&g_sig_a, &g_rt);
  uintptr_t b = sfsm_sig_get(&g_sig_b, &g_rt);
  g_hits[idx] = (int)(a + b);
  g_total_runs++;
}

static void test_multiword_signals_over_100(void) {
  uint32_t dirty[TEST_WORDS];
  uint32_t active[TEST_WORDS];
  SfsmEffectFn effects[TEST_WORDS * 32u];
  void *uds[TEST_WORDS * 32u];
  uint32_t subs_a[TEST_WORDS];
  uint32_t subs_b[TEST_WORDS];

  sfsm_rt_init(&g_rt, dirty, active, effects, uds, TEST_WORDS);
  sfsm_sig_init(&g_sig_a, 1u, subs_a, TEST_WORDS);
  sfsm_sig_init(&g_sig_b, 10u, subs_b, TEST_WORDS);

  for (uintptr_t i = 0; i < 100u; i++) {
    g_hits[i] = 0;
    int32_t id = sfsm_effect_reg(&g_rt, subscriber_cb, (void *)i);
    assert(id == (int32_t)i);
    sfsm_effect_run(&g_rt, (uint16_t)id);
    assert(g_hits[i] == 11);
  }

  g_total_runs = 0;
  sfsm_batch_enter(&g_rt);
  sfsm_sig_set(&g_sig_a, &g_rt, 5u);
  sfsm_sig_set(&g_sig_b, &g_rt, 20u);
  assert(g_total_runs == 0); /* Glitch-free: deferred until batch exit */
  sfsm_batch_exit(&g_rt);

  assert(g_total_runs == 100);
  for (int i = 0; i < 100; i++) {
    assert(g_hits[i] == 25);
  }

  /* Unregister subscriber #95 (word 2, bit 31) and verify it no longer runs */
  sfsm_effect_unreg(&g_rt, 95u);
  g_total_runs = 0;
  sfsm_sig_set(&g_sig_a, &g_rt, 7u);
  assert(g_total_runs == 99);
  assert(g_hits[95] == 25);
  assert(g_hits[99] == 27);
}

/* --- Test 3: Child Machine Pre-Allocated Slot --- */
static void test_child_machine(void) {
  enum { P_IDLE = 0, P_RUNNING, P_DONE };
  enum { C_STEP = 0, C_END };
  enum { EV_GO = 1, EV_STEP_DONE = 2, EV_CHILD_DONE = 9 };

  static const SfsmTransition p_edges[] = {
    { EV_GO, P_RUNNING, NULL, NULL },
    { EV_CHILD_DONE, P_DONE, NULL, NULL },
  };
  static const SfsmState p_states[] = {
    { 0, 1, 0u, NULL, NULL },
    { 1, 1, 0u, NULL, NULL },
    { 0, 0, SFSM_FLAG_FINAL, NULL, NULL },
  };
  static const SfsmDef p_def = { p_states, 3, p_edges, 2, P_IDLE, EV_CHILD_DONE, 0xFFFCu };

  static const SfsmTransition c_edges[] = {
    { EV_STEP_DONE, C_END, NULL, NULL },
  };
  static const SfsmState c_states[] = {
    { 0, 1, 0u, NULL, NULL },
    { 0, 0, SFSM_FLAG_FINAL, NULL, NULL },
  };
  static const SfsmDef c_def = { c_states, 2, c_edges, 1, C_STEP, EV_CHILD_DONE, 0xFFFCu };

  Sfsm parent, child;
  sfsm_init(&parent, &p_def, NULL, NULL);
  assert(sfsm_send(&parent, EV_GO, 0));
  sfsm_attach_child(&parent, &child, &c_def, NULL);
  assert(parent.child == &child);

  assert(sfsm_send(&child, EV_STEP_DONE, 0));
  assert(parent.current == P_DONE);
  assert(sfsm_is_final(&parent));

  /* Parent delegates unhandled EV_STEP_DONE to active child */
  Sfsm parent2, child2;
  sfsm_init(&parent2, &p_def, NULL, NULL);
  assert(sfsm_send(&parent2, EV_GO, 0));
  sfsm_attach_child(&parent2, &child2, &c_def, NULL);
  assert(sfsm_send(&parent2, EV_STEP_DONE, 0));
  assert(parent2.current == P_DONE);
  assert(sfsm_is_final(&parent2));
}

/* --- Test 4: Signal Peek, Unlink, Untrack, Nested Batch, Capacity & Reuse --- */
static int g_untrack_runs = 0;
static SfsmSignal g_sig_c;
static SfsmSignal g_sig_d;

static void untrack_reader(void *ud) {
  (void)ud;
  (void)sfsm_sig_get(&g_sig_d, &g_rt);
}

static void untrack_effect_cb(void *ud) {
  (void)ud;
  (void)sfsm_sig_get(&g_sig_c, &g_rt);
  (void)sfsm_sig_peek(&g_sig_d);
  sfsm_untrack(&g_rt, untrack_reader, NULL);
  g_untrack_runs++;
}

static void noop_effect(void *ud) {
  (void)ud;
}

static void test_signal_edge_cases(void) {
  uint32_t dirty[1];
  uint32_t active[1];
  SfsmEffectFn effects[32];
  void *uds[32];
  uint32_t subs_c[1];
  uint32_t subs_d[1];

  sfsm_rt_init(&g_rt, dirty, active, effects, uds, 1u);
  sfsm_sig_init(&g_sig_c, 1u, subs_c, 1u);
  sfsm_sig_init(&g_sig_d, 2u, subs_d, 1u);

  int32_t eff_id = sfsm_effect_reg(&g_rt, untrack_effect_cb, NULL);
  assert(eff_id == 0);
  sfsm_effect_run(&g_rt, (uint16_t)eff_id);
  assert(g_untrack_runs == 1);

  /* Setting g_sig_d must NOT trigger untrack_effect_cb (peek + untrack) */
  sfsm_sig_set(&g_sig_d, &g_rt, 99u);
  assert(g_untrack_runs == 1);

  /* Setting g_sig_c to the SAME value must NOT trigger */
  sfsm_sig_set(&g_sig_c, &g_rt, 1u);
  assert(g_untrack_runs == 1);

  /* Nested batch defers flush until outermost batch exits */
  sfsm_batch_enter(&g_rt);
  sfsm_batch_enter(&g_rt);
  sfsm_sig_set(&g_sig_c, &g_rt, 2u);
  assert(g_untrack_runs == 1);
  sfsm_batch_exit(&g_rt);
  assert(g_untrack_runs == 1);
  sfsm_batch_exit(&g_rt);
  assert(g_untrack_runs == 2);

  /* Explicit unlink stops future notifications */
  sfsm_sig_unlink(&g_sig_c, (uint16_t)eff_id);
  sfsm_sig_set(&g_sig_c, &g_rt, 3u);
  assert(g_untrack_runs == 2);

  /* Fill remaining 31 slots, verify overflow returns -1, then free & reuse */
  for (int i = 1; i < 32; i++) {
    assert(sfsm_effect_reg(&g_rt, noop_effect, NULL) == i);
  }
  assert(sfsm_effect_reg(&g_rt, noop_effect, NULL) == -1);
  sfsm_effect_unreg(&g_rt, 5u);
  assert(sfsm_effect_reg(&g_rt, noop_effect, NULL) == 5);
}

/* --- Test 5: sig_current, on_change, Guard Fallthrough, Immediate Loop Cap --- */
static int g_state_signal_runs = 0;
static SfsmStateId g_last_sig_state = 0;
static SfsmSignal g_sig_cur;
static int g_on_change_count = 0;
static SfsmStateId g_on_change_state = 0;

static void on_state_sig_effect(void *ud) {
  (void)ud;
  g_last_sig_state = (SfsmStateId)sfsm_sig_get(&g_sig_cur, &g_rt);
  g_state_signal_runs++;
}

static void on_change_hook(Sfsm *fsm, SfsmStateId state, SfsmEventId ev, uintptr_t arg) {
  (void)fsm;
  (void)ev;
  (void)arg;
  g_on_change_count++;
  g_on_change_state = state;
}

static bool guard_always_false(const void *c, SfsmEventId ev, uintptr_t arg) {
  (void)c;
  (void)ev;
  (void)arg;
  return false;
}

static void test_signals_on_change_fallthrough_and_dispose(void) {
  enum { S_A = 0, S_B, S_C, S_LOOP };
  enum { E_NEXT = 1, E_LOOP = 2 };

  static const SfsmTransition edges[] = {
    { E_NEXT, S_B, guard_always_false, NULL }, /* Fallthrough: guard fails */
    { E_NEXT, S_C, NULL, NULL },               /* Second edge for E_NEXT succeeds */
    { E_LOOP, S_LOOP, NULL, NULL },
    { SFSM_EV_IMMEDIATE, S_LOOP, NULL, NULL }, /* Infinite immediate self-loop */
  };
  static const SfsmState states[] = {
    { 0, 3, 0u, on_enter_hook, on_exit_hook },
    { 0, 0, 0u, on_enter_hook, on_exit_hook },
    { 0, 0, 0u, on_enter_hook, on_exit_hook },
    { 3, 1, SFSM_FLAG_HAS_IMMEDIATE, NULL, NULL },
  };
  static const SfsmDef def = { states, 4, edges, 4, S_A, 0u, 0u };

  uint32_t dirty[1], active[1], subs_cur[1];
  SfsmEffectFn effects[32];
  void *uds[32];
  sfsm_rt_init(&g_rt, dirty, active, effects, uds, 1u);
  sfsm_sig_init(&g_sig_cur, S_A, subs_cur, 1u);

  int32_t eff = sfsm_effect_reg(&g_rt, on_state_sig_effect, NULL);
  assert(eff == 0);
  sfsm_effect_run(&g_rt, (uint16_t)eff);
  assert(g_state_signal_runs == 1);
  assert(g_last_sig_state == S_A);

  CounterCtx ctx = { 0, 0, 0 };
  Sfsm fsm;
  sfsm_init(&fsm, &def, &ctx, &g_rt);
  fsm.sig_current = &g_sig_cur;
  fsm.on_change = on_change_hook;
  g_on_change_count = 0;

  /* Guard fallthrough takes second E_NEXT edge to S_C */
  assert(sfsm_send(&fsm, E_NEXT, 0u));
  assert(fsm.current == S_C);
  assert(g_state_signal_runs == 2);
  assert(g_last_sig_state == S_C);
  assert(g_on_change_count == 1);
  assert(g_on_change_state == S_C);
  assert(ctx.entered == 2); /* S_A init + S_C */
  assert(ctx.exited == 1);  /* S_A */

  /* Dispose runs on_exit and blocks subsequent send/resolve */
  uint16_t ep = fsm.epoch;
  sfsm_dispose(&fsm);
  assert(fsm.disposed == 1u);
  assert(ctx.exited == 2);
  assert(!sfsm_send(&fsm, E_NEXT, 0u));
  assert(!sfsm_resolve(&fsm, ep, E_NEXT, 0u));
  assert(!sfsm_resolve(&fsm, fsm.epoch, E_NEXT, 0u));

  /* Immediate self-loop stops cleanly at SFSM_MAX_IMM_STEPS */
  CounterCtx ctx_loop = { 0, 0, 0 };
  Sfsm loop_fsm;
  sfsm_init(&loop_fsm, &def, &ctx_loop, NULL);
  assert(!sfsm_send(&loop_fsm, E_LOOP, 0u));
  assert(loop_fsm.current == S_LOOP);
  sfsm_dispose(&loop_fsm);
}

/* --- Test 6: Child Cancellation on Parent Exit & Immediate-Final Child --- */
static void test_child_cancellation_and_immediate_final(void) {
  enum { P_IDLE = 0, P_RUN, P_CANCELLED, P_DONE };
  enum { C_START = 0, C_END };
  enum { E_GO = 1, E_CANCEL = 2 };

  static const SfsmTransition p_edges[] = {
    { E_GO, P_RUN, NULL, NULL },
    { E_CANCEL, P_CANCELLED, NULL, NULL },
    { 0xFFFDu, P_DONE, NULL, NULL }, /* Default ev_done when def.ev_done == 0 */
  };
  static const SfsmState p_states[] = {
    { 0, 1, 0u, NULL, NULL },
    { 1, 2, 0u, NULL, NULL },
    { 0, 0, SFSM_FLAG_FINAL, NULL, NULL },
    { 0, 0, SFSM_FLAG_FINAL, NULL, NULL },
  };
  static const SfsmDef p_def = { p_states, 4, p_edges, 3, P_IDLE, 0u, 0u };

  /* Child 1: stays in C_START until cancelled by parent exit */
  static const SfsmState c1_states[] = {
    { 0, 0, 0u, NULL, on_exit_hook },
  };
  static const SfsmDef c1_def = { c1_states, 1, NULL, 0, C_START, 0u, 0u };

  CounterCtx c_ctx = { 0, 0, 0 };
  Sfsm parent, child;
  sfsm_init(&parent, &p_def, NULL, NULL);
  assert(sfsm_send(&parent, E_GO, 0u));
  sfsm_attach_child(&parent, &child, &c1_def, &c_ctx);
  assert(parent.child == &child);

  /* Parent leaves P_RUN -> child is disposed and on_exit runs */
  assert(sfsm_send(&parent, E_CANCEL, 0u));
  assert(parent.current == P_CANCELLED);
  assert(parent.child == NULL);
  assert(child.disposed == 1u);
  assert(c_ctx.exited == 1);
  sfsm_dispose(&parent);

  /* Child 2: initial state is already SFSM_FLAG_FINAL -> parent completes immediately */
  static const SfsmState c2_states[] = {
    { 0, 0, SFSM_FLAG_FINAL, NULL, NULL },
  };
  static const SfsmDef c2_def = { c2_states, 1, NULL, 0, 0, 0u, 0u };

  sfsm_init(&parent, &p_def, NULL, NULL);
  assert(sfsm_send(&parent, E_GO, 0u));
  sfsm_attach_child(&parent, &child, &c2_def, NULL);
  assert(parent.current == P_DONE);
  assert(parent.child == NULL);
  assert(sfsm_is_final(&parent));
  sfsm_dispose(&parent);
}

int main(void) {
  test_csr_fsm_and_immediate();
  test_multiword_signals_over_100();
  test_child_machine();
  test_signal_edge_cases();
  test_signals_on_change_fallthrough_and_dispose();
  test_child_cancellation_and_immediate_final();
  printf("All C99 signalFSM tests passed!\n");
  return 0;
}

