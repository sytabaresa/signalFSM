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
}

int main(void) {
  test_csr_fsm_and_immediate();
  test_multiword_signals_over_100();
  test_child_machine();
  printf("All C99 signalFSM tests passed!\n");
  return 0;
}

