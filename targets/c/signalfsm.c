#include "signalfsm.h"

static void zero_words(uint32_t *words, uint16_t count) {
  for (uint16_t i = 0; i < count; i++) {
    words[i] = 0u;
  }
}

static uint16_t ctz32(uint32_t x) {
#if defined(__GNUC__) || defined(__clang__)
  return (uint16_t)__builtin_ctz(x);
#else
  uint16_t n = 0u;
  while ((x & 1u) == 0u) {
    x >>= 1u;
    n++;
  }
  return n;
#endif
}

void sfsm_rt_init(
  SfsmRuntime *rt,
  uint32_t *dirty_words,
  uint32_t *active_words,
  SfsmEffectFn *effects,
  void **user_data,
  uint16_t word_count
) {
  rt->dirty_words = dirty_words;
  rt->active_words = active_words;
  rt->effects = effects;
  rt->user_data = user_data;
  rt->word_count = word_count;
  rt->effect_count = 0u;
  rt->batch_depth = 0u;
  rt->active_effect = -1;
  zero_words(dirty_words, word_count);
  zero_words(active_words, word_count);
}

int32_t sfsm_effect_reg(SfsmRuntime *rt, SfsmEffectFn fn, void *user_data) {
  uint16_t cap = (uint16_t)(rt->word_count * 32u);
  for (uint16_t w = 0; w < rt->word_count; w++) {
    uint32_t free_bits = ~rt->active_words[w];
    if (free_bits != 0u) {
      uint16_t bit = ctz32(free_bits);
      uint16_t id = (uint16_t)(w * 32u + bit);
      if (id >= cap) return -1;
      rt->active_words[w] |= (1u << bit);
      rt->effects[id] = fn;
      rt->user_data[id] = user_data;
      if (id >= rt->effect_count) {
        rt->effect_count = (uint16_t)(id + 1u);
      }
      return (int32_t)id;
    }
  }
  return -1;
}

void sfsm_effect_unreg(SfsmRuntime *rt, uint16_t effect_id) {
  uint16_t w = (uint16_t)(effect_id >> 5u);
  if (w >= rt->word_count) return;
  uint32_t mask = ~(1u << (effect_id & 31u));
  rt->active_words[w] &= mask;
  rt->dirty_words[w] &= mask;
  rt->effects[effect_id] = NULL;
  rt->user_data[effect_id] = NULL;
}

void sfsm_effect_run(SfsmRuntime *rt, uint16_t effect_id) {
  uint16_t w = (uint16_t)(effect_id >> 5u);
  if (w >= rt->word_count) return;
  if ((rt->active_words[w] & (1u << (effect_id & 31u))) == 0u) return;
  SfsmEffectFn fn = rt->effects[effect_id];
  if (!fn) return;
  int32_t prev = rt->active_effect;
  rt->active_effect = (int32_t)effect_id;
  fn(rt->user_data[effect_id]);
  rt->active_effect = prev;
}

static void sfsm_flush(SfsmRuntime *rt) {
  for (;;) {
    bool any = false;
    for (uint16_t w = 0; w < rt->word_count; w++) {
      uint32_t bits = rt->dirty_words[w] & rt->active_words[w];
      if (bits == 0u) {
        rt->dirty_words[w] = 0u;
        continue;
      }
      rt->dirty_words[w] = 0u;
      any = true;
      while (bits != 0u) {
        uint16_t bit = ctz32(bits);
        bits &= (bits - 1u);
        uint16_t id = (uint16_t)(w * 32u + bit);
        sfsm_effect_run(rt, id);
      }
    }
    if (!any) break;
  }
}

void sfsm_batch_enter(SfsmRuntime *rt) {
  if (rt) rt->batch_depth++;
}

void sfsm_batch_exit(SfsmRuntime *rt) {
  if (!rt || rt->batch_depth == 0u) return;
  if (--rt->batch_depth == 0u) {
    sfsm_flush(rt);
  }
}

void sfsm_untrack(SfsmRuntime *rt, SfsmEffectFn fn, void *user_data) {
  if (!rt) {
    if (fn) fn(user_data);
    return;
  }
  int32_t prev = rt->active_effect;
  rt->active_effect = -1;
  if (fn) fn(user_data);
  rt->active_effect = prev;
}

void sfsm_sig_init(SfsmSignal *sig, uintptr_t initial, uint32_t *subs_words, uint16_t word_count) {
  sig->value = initial;
  sig->subs_words = subs_words;
  sig->word_count = word_count;
  zero_words(subs_words, word_count);
}

uintptr_t sfsm_sig_get(SfsmSignal *sig, SfsmRuntime *rt) {
  if (rt && rt->active_effect >= 0) {
    uint16_t id = (uint16_t)rt->active_effect;
    uint16_t w = (uint16_t)(id >> 5u);
    if (w < sig->word_count) {
      sig->subs_words[w] |= (1u << (id & 31u));
    }
  }
  return sig->value;
}

uintptr_t sfsm_sig_peek(const SfsmSignal *sig) {
  return sig->value;
}

void sfsm_sig_set(SfsmSignal *sig, SfsmRuntime *rt, uintptr_t next) {
  if (sig->value == next) return;
  sig->value = next;
  if (!rt) return;
  uint16_t n = sig->word_count < rt->word_count ? sig->word_count : rt->word_count;
  for (uint16_t w = 0; w < n; w++) {
    rt->dirty_words[w] |= sig->subs_words[w];
  }
  if (rt->batch_depth == 0u) {
    sfsm_flush(rt);
  }
}

void sfsm_sig_unlink(SfsmSignal *sig, uint16_t effect_id) {
  uint16_t w = (uint16_t)(effect_id >> 5u);
  if (w < sig->word_count) {
    sig->subs_words[w] &= ~(1u << (effect_id & 31u));
  }
}

static bool enter_state(Sfsm *fsm, SfsmStateId target, SfsmEventId ev, uintptr_t arg, bool is_init, bool notify) {
  if (fsm->disposed) return false;

  if (!is_init) {
    const SfsmState *prev_st = &fsm->def->states[fsm->current];
    if (prev_st->on_exit) prev_st->on_exit(fsm, fsm->current, ev, arg);
    if (fsm->child) {
      sfsm_dispose(fsm->child);
      fsm->child = NULL;
    }
  }

  SfsmStateId next = target;
  uint16_t steps = 0u;

  for (;;) {
    fsm->current = next;
    fsm->epoch++;
    if (fsm->sig_current) {
      sfsm_sig_set(fsm->sig_current, fsm->rt, (uintptr_t)next);
    }

    const SfsmState *st = &fsm->def->states[next];
    if (st->on_enter) {
      st->on_enter(fsm, next, ev, arg);
      if (fsm->disposed) return true;
    }

    if (st->flags & SFSM_FLAG_HAS_IMMEDIATE) {
      bool moved = false;
      for (uint16_t i = 0; i < st->edge_count; i++) {
        const SfsmTransition *imm = &fsm->def->edges[st->edge_start + i];
        if (imm->event == SFSM_EV_IMMEDIATE && (!imm->guard || imm->guard(fsm->ctx, ev, arg))) {
          if (++steps > SFSM_MAX_IMM_STEPS) return false;
          if (imm->action) imm->action(fsm->ctx, ev, arg);
          if (st->on_exit) st->on_exit(fsm, next, ev, arg);
          next = imm->target;
          moved = true;
          break;
        }
      }
      if (moved) continue;
    }
    break;
  }

  if (notify && fsm->on_change && !fsm->disposed) {
    fsm->on_change(fsm, fsm->current, ev, arg);
  }

  if (fsm->parent && !fsm->parent->disposed && sfsm_is_final(fsm)) {
    Sfsm *parent = fsm->parent;
    SfsmEventId ev_done = parent->def->ev_done ? parent->def->ev_done : 0xFFFDu;
    parent->child = NULL;
    fsm->parent = NULL;
    sfsm_send(parent, ev_done, (uintptr_t)fsm->ctx);
  }

  return true;
}

void sfsm_init(Sfsm *fsm, const SfsmDef *def, void *ctx, SfsmRuntime *rt) {
  fsm->def = def;
  fsm->ctx = ctx;
  fsm->rt = rt;
  fsm->sig_current = NULL;
  fsm->child = NULL;
  fsm->parent = NULL;
  fsm->on_change = NULL;
  fsm->current = def->initial;
  fsm->epoch = 0u;
  fsm->disposed = 0u;
  if (rt) sfsm_batch_enter(rt);
  enter_state(fsm, def->initial, SFSM_EV_NONE, 0u, true, false);
  if (rt) sfsm_batch_exit(rt);
}

bool sfsm_send(Sfsm *fsm, SfsmEventId ev, uintptr_t arg) {
  if (!fsm || fsm->disposed || fsm->current >= fsm->def->state_count) return false;
  const SfsmState *st = &fsm->def->states[fsm->current];
  for (uint16_t i = 0; i < st->edge_count; i++) {
    const SfsmTransition *t = &fsm->def->edges[st->edge_start + i];
    if (t->event == ev && (!t->guard || t->guard(fsm->ctx, ev, arg))) {
      if (fsm->rt) sfsm_batch_enter(fsm->rt);
      if (t->action) t->action(fsm->ctx, ev, arg);
      bool ok = enter_state(fsm, t->target, ev, arg, false, true);
      if (fsm->rt) sfsm_batch_exit(fsm->rt);
      return ok;
    }
  }
  if (fsm->child) {
    return sfsm_send(fsm->child, ev, arg);
  }
  return false;
}

bool sfsm_resolve(Sfsm *fsm, uint16_t expected_epoch, SfsmEventId ev, uintptr_t arg) {
  if (!fsm || fsm->disposed || fsm->epoch != expected_epoch) return false;
  return sfsm_send(fsm, ev, arg);
}

void sfsm_attach_child(Sfsm *parent, Sfsm *child, const SfsmDef *child_def, void *child_ctx) {
  if (!parent || parent->disposed || !child) return;
  parent->child = child;
  sfsm_init(child, child_def, child_ctx, parent->rt);
  child->parent = parent;
  if (!parent->disposed && sfsm_is_final(child)) {
    SfsmEventId ev_done = parent->def->ev_done ? parent->def->ev_done : 0xFFFDu;
    parent->child = NULL;
    child->parent = NULL;
    sfsm_send(parent, ev_done, (uintptr_t)child_ctx);
  }
}

bool sfsm_is_final(const Sfsm *fsm) {
  if (!fsm || fsm->current >= fsm->def->state_count) return false;
  return (fsm->def->states[fsm->current].flags & SFSM_FLAG_FINAL) != 0u;
}

void sfsm_dispose(Sfsm *fsm) {
  if (!fsm || fsm->disposed) return;
  fsm->disposed = 1u;
  fsm->epoch++;
  if (fsm->child) {
    sfsm_dispose(fsm->child);
    fsm->child = NULL;
  }
  if (fsm->current < fsm->def->state_count) {
    const SfsmState *st = &fsm->def->states[fsm->current];
    if (st->on_exit) st->on_exit(fsm, fsm->current, SFSM_EV_NONE, 0u);
  }
}

