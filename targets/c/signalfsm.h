#ifndef SIGNALFSM_H
#define SIGNALFSM_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifndef SFSM_MAX_IMM_STEPS
#define SFSM_MAX_IMM_STEPS 100u
#endif

#define SFSM_EV_IMMEDIATE 0xFFFFu
#define SFSM_EV_NONE      0xFFFEu

#define SFSM_FLAG_FINAL         0x01u
#define SFSM_FLAG_HAS_IMMEDIATE 0x02u
#define SFSM_FLAG_HAS_INVOKE    0x04u

typedef uint16_t SfsmStateId;
typedef uint16_t SfsmEventId;

typedef struct Sfsm Sfsm;
typedef struct SfsmRuntime SfsmRuntime;

/** Guard predicate evaluated before firing a transition. */
typedef bool (*SfsmGuardFn)(const void *ctx, SfsmEventId ev, uintptr_t arg);

/** Action/reducer callback mutating `ctx` in place during a transition. */
typedef void (*SfsmActionFn)(void *ctx, SfsmEventId ev, uintptr_t arg);

/** Lifecycle hook invoked when entering or exiting a state. */
typedef void (*SfsmLifecycleFn)(Sfsm *fsm, SfsmStateId state, SfsmEventId ev, uintptr_t arg);

/** Effect callback invoked when any tracked signal changes. */
typedef void (*SfsmEffectFn)(void *user_data);

/** Flat CSR transition edge (lives in ROM/Flash or Wasm linear memory). */
typedef struct {
  SfsmEventId  event;   /**< Event ID, or SFSM_EV_IMMEDIATE for eventless transitions. */
  SfsmStateId  target;  /**< Target state ID. */
  SfsmGuardFn  guard;   /**< Optional guard predicate (NULL if unguarded). */
  SfsmActionFn action;  /**< Optional in-place context mutator/action (NULL if none). */
} SfsmTransition;

/** Flat CSR state descriptor (lives in ROM/Flash or Wasm linear memory). */
typedef struct {
  uint16_t        edge_start; /**< Start index in SfsmDef.edges. */
  uint16_t        edge_count; /**< Number of outgoing edges for this state. */
  uint8_t         flags;      /**< Bitmask of SFSM_FLAG_* flags. */
  SfsmLifecycleFn on_enter;   /**< Optional entry/invoke hook. */
  SfsmLifecycleFn on_exit;    /**< Optional exit/cleanup hook. */
} SfsmState;

/** Immutable machine definition. */
typedef struct {
  const SfsmState      *states;
  uint16_t              state_count;
  const SfsmTransition *edges;
  uint16_t              edge_count;
  SfsmStateId           initial;
  SfsmEventId           ev_done;    /**< Event ID dispatched on child completion (default 0xFFFD). */
  SfsmEventId           ev_error;   /**< Event ID dispatched on async error (default 0xFFFC). */
} SfsmDef;

/**
 * Multi-word bitset effect runtime (zero malloc, lifts 32/64 subscriber limit).
 * Caller supplies `dirty_words` of length `word_count` and `effects` of length `word_count * 32`.
 */
struct SfsmRuntime {
  uint32_t     *dirty_words;
  uint32_t     *active_words;
  SfsmEffectFn *effects;
  void        **user_data;
  uint16_t      word_count;
  uint16_t      effect_count;
  uint16_t      batch_depth;
  int32_t       active_effect; /**< Currently tracking effect ID, or -1 if untracked. */
};

/**
 * Multi-word bitset reactive signal (0 heap allocations, supports arbitrary subscriber counts).
 * Caller supplies `subs_words` of length `rt->word_count`.
 */
typedef struct {
  uintptr_t  value;
  uint32_t  *subs_words;
  uint16_t   word_count;
} SfsmSignal;

/** Running state machine instance (fixed-size struct, zero heap). */
struct Sfsm {
  const SfsmDef *def;
  void          *ctx;
  SfsmRuntime   *rt;          /**< Optional signal runtime (NULL in minimal zero-signal mode). */
  SfsmSignal    *sig_current; /**< Optional signal mirroring `current`. */
  Sfsm          *child;       /**< Optional pre-allocated child FSM slot. */
  Sfsm          *parent;      /**< Optional parent FSM notified when child reaches final state. */
  SfsmLifecycleFn on_change;  /**< Optional transition notification callback. */
  SfsmStateId    current;
  uint16_t       epoch;
  uint8_t        disposed;
};

/* --- Multi-word Bitmask Micro-Signal API --- */

/** Initialize a signal runtime with caller-provided buffers (no 32/64 cap). */
void sfsm_rt_init(
  SfsmRuntime *rt,
  uint32_t *dirty_words,
  uint32_t *active_words,
  SfsmEffectFn *effects,
  void **user_data,
  uint16_t word_count
);

/** Register an effect callback and return its integer slot ID (`-1` if full). */
int32_t sfsm_effect_reg(SfsmRuntime *rt, SfsmEffectFn fn, void *user_data);

/** Unregister an effect slot and clear its active bit. */
void sfsm_effect_unreg(SfsmRuntime *rt, uint16_t effect_id);

/** Run an effect immediately with dependency tracking. */
void sfsm_effect_run(SfsmRuntime *rt, uint16_t effect_id);

/** Enter a non-tracking, batched signal frame. */
void sfsm_batch_enter(SfsmRuntime *rt);

/** Exit a batch frame and flush dirty effects when depth reaches 0. */
void sfsm_batch_exit(SfsmRuntime *rt);

/** Execute a callback without registering signal reads on the active effect. */
void sfsm_untrack(SfsmRuntime *rt, SfsmEffectFn fn, void *user_data);

/** Initialize a signal with an initial value and caller-provided subscriber bitset buffer. */
void sfsm_sig_init(SfsmSignal *sig, uintptr_t initial, uint32_t *subs_words, uint16_t word_count);

/** Read a signal value, subscribing `rt->active_effect` if inside a tracking effect. */
uintptr_t sfsm_sig_get(SfsmSignal *sig, SfsmRuntime *rt);

/** Read a signal value without subscribing. */
uintptr_t sfsm_sig_peek(const SfsmSignal *sig);

/** Write a signal value and mark/flush subscribed effects if changed. */
void sfsm_sig_set(SfsmSignal *sig, SfsmRuntime *rt, uintptr_t next);

/** Detach `effect_id` from a signal's subscriber bitset. */
void sfsm_sig_unlink(SfsmSignal *sig, uint16_t effect_id);

/* --- CSR State Machine API --- */

/** Initialize and enter the initial state of `fsm` (resolving initial immediate chains). */
void sfsm_init(Sfsm *fsm, const SfsmDef *def, void *ctx, SfsmRuntime *rt);

/** Dispatch an event to `fsm`. Returns true if a transition fired. */
bool sfsm_send(Sfsm *fsm, SfsmEventId ev, uintptr_t arg);

/** Resolve an async/ISR event only if `fsm->epoch == expected_epoch` and not disposed. */
bool sfsm_resolve(Sfsm *fsm, uint16_t expected_epoch, SfsmEventId ev, uintptr_t arg);

/** Attach a pre-allocated child machine to `fsm` and enter its initial state. */
void sfsm_attach_child(Sfsm *parent, Sfsm *child, const SfsmDef *child_def, void *child_ctx);

/** Return true if `fsm` is currently in a final state. */
bool sfsm_is_final(const Sfsm *fsm);

/** Dispose `fsm`, increment `epoch`, run exit hook, and dispose any active child. */
void sfsm_dispose(Sfsm *fsm);

#ifdef __cplusplus
}
#endif

#endif /* SIGNALFSM_H */

