"""
signalFSM for MicroPython & CPython 3.x.

Applies all optimizations from OPTIMIZATION.md:
- Zero `set()` allocations: arbitrary-precision integer bitmask micro-signals
  (naturally lifts any 32/64 subscriber limit)
- `__slots__` on every struct/class for minimal SRAM footprint
- Return-only `effect` cleanups and glitch-free `batch()` diamonds
- Flat CSR integer-ID transition tables (`EV_IMMEDIATE = 0xFFFF`)
- In-place mutable `context` (`guard` + `action`, zero per-transition dict clones)
- Epoch-guarded async resolution (`resolve(expected_epoch, ...)`) and child FSM slots
"""

EV_IMMEDIATE = 0xFFFF
EV_NONE = 0xFFFE
EV_DONE = 0xFFFD
EV_ERROR = 0xFFFC
MAX_IMMEDIATE_STEPS = 100

FLAG_FINAL = 1
FLAG_HAS_IMMEDIATE = 2
FLAG_HAS_INVOKE = 4

_SENTINEL = object()

# --- Arbitrary-Precision Bitmask Micro-Signal Engine (Zero Set) ---

_active_sub = None
_depth = 0
_dirty_mask = 0
_next_sub_id = 0
_subs_by_id = []


class _Sub:
    __slots__ = ("id", "bit", "deps", "fn", "clean", "alive", "on_invalidate")

    def __init__(self, sub_id, fn, on_invalidate=None):
        self.id = sub_id
        self.bit = 1 << sub_id
        self.deps = []
        self.fn = fn
        self.clean = None
        self.alive = True
        self.on_invalidate = on_invalidate


def _unlink(sub):
    bit_inv = ~sub.bit
    deps = sub.deps
    for i in range(len(deps)):
        deps[i]._subs_mask &= bit_inv
    deps.clear()


def _flush():
    global _dirty_mask
    while _dirty_mask:
        mask = _dirty_mask
        _dirty_mask = 0
        while mask:
            lsb = mask & -mask
            mask ^= lsb
            idx = lsb.bit_length() - 1
            sub = _subs_by_id[idx]
            if sub is not None and sub.alive:
                _run_effect(sub)


def _run_effect(sub):
    global _active_sub
    if not sub.alive:
        return
    _unlink(sub)
    if sub.clean is not None:
        c = sub.clean
        sub.clean = None
        c()
    prev = _active_sub
    _active_sub = sub
    ret = None
    try:
        ret = sub.fn()
    finally:
        _active_sub = prev
        if callable(ret):
            if not sub.alive:
                ret()
            else:
                sub.clean = ret


def _notify(subs_mask):
    global _depth, _dirty_mask
    if not subs_mask:
        return
    _depth += 1
    try:
        # First propagate invalidation to any computed subscribers synchronously
        mask = subs_mask
        while mask:
            lsb = mask & -mask
            mask ^= lsb
            idx = lsb.bit_length() - 1
            sub = _subs_by_id[idx]
            if sub is not None and sub.alive:
                if sub.on_invalidate is not None:
                    sub.on_invalidate()
                else:
                    _dirty_mask |= lsb
    finally:
        _depth -= 1
        if _depth == 0 and _dirty_mask:
            _flush()


class Signal:
    """Callable reactive signal with arbitrary-precision subscriber bitmask."""

    __slots__ = ("_val", "_subs_mask")

    def __init__(self, initial=None):
        self._val = initial
        self._subs_mask = 0

    def __call__(self, value=_SENTINEL):
        if value is not _SENTINEL:
            if self._val is not value and self._val != value:
                self._val = value
                if self._subs_mask:
                    _notify(self._subs_mask)
            return None
        if _active_sub is not None:
            bit = _active_sub.bit
            if not (self._subs_mask & bit):
                self._subs_mask |= bit
                _active_sub.deps.append(self)
        return self._val

    def peek(self):
        return self._val


class Computed:
    """Lazy pull-evaluated derived signal."""

    __slots__ = ("_get", "_val", "_dirty", "_subs_mask", "_sub")

    def __init__(self, getter):
        self._get = getter
        self._val = None
        self._dirty = True
        self._subs_mask = 0
        self._sub = _alloc_sub(None, on_invalidate=self._invalidate)

    def _invalidate(self):
        if not self._dirty:
            self._dirty = True
            if self._subs_mask:
                _notify(self._subs_mask)

    def __call__(self):
        global _active_sub
        if _active_sub is not None:
            bit = _active_sub.bit
            if not (self._subs_mask & bit):
                self._subs_mask |= bit
                _active_sub.deps.append(self)
        if self._dirty:
            _unlink(self._sub)
            prev = _active_sub
            _active_sub = self._sub
            try:
                self._val = self._get()
                self._dirty = False
            finally:
                _active_sub = prev
        return self._val

    def peek(self):
        return untrack(self)


def _alloc_sub(fn, on_invalidate=None):
    global _next_sub_id
    sub_id = _next_sub_id
    _next_sub_id += 1
    sub = _Sub(sub_id, fn, on_invalidate)
    _subs_by_id.append(sub)
    return sub


def signal(initial=None):
    return Signal(initial)


def computed(getter):
    return Computed(getter)


def effect(fn):
    sub = _alloc_sub(fn)
    _run_effect(sub)

    def dispose():
        if sub.alive:
            sub.alive = False
            _unlink(sub)
            if sub.clean is not None:
                c = sub.clean
                sub.clean = None
                c()
            _subs_by_id[sub.id] = None

    return dispose


def batch(fn):
    global _depth
    _depth += 1
    try:
        return fn()
    finally:
        _depth -= 1
        if _depth == 0 and _dirty_mask:
            _flush()


def untrack(fn):
    global _active_sub
    prev = _active_sub
    _active_sub = None
    try:
        return fn()
    finally:
        _active_sub = prev


# --- Declarative DSL & Flat CSR Machine Compiler ---


class Guard:
    __slots__ = ("fn",)

    def __init__(self, fn):
        self.fn = fn


class Action:
    __slots__ = ("fn",)

    def __init__(self, fn):
        self.fn = fn


class TransitionDef:
    __slots__ = ("event", "target", "guards", "actions")

    def __init__(self, event, target, modifiers=()):
        self.event = event
        self.target = target
        guards = []
        actions = []
        for m in modifiers:
            if isinstance(m, Guard):
                guards.append(m.fn)
            elif isinstance(m, Action):
                actions.append(m.fn)
        self.guards = tuple(guards)
        self.actions = tuple(actions)


class WatchDef:
    __slots__ = ("selector", "event")

    def __init__(self, selector, event):
        self.selector = selector
        self.event = event


class StateDef:
    __slots__ = ("transitions", "immediates", "watchers", "invoke_source", "invoke_kind", "is_final")

    def __init__(self, items=(), invoke_source=None, invoke_kind=0):
        transitions = []
        immediates = []
        watchers = []
        for item in items:
            if isinstance(item, TransitionDef):
                if item.event == EV_IMMEDIATE:
                    immediates.append(item)
                else:
                    transitions.append(item)
            elif isinstance(item, WatchDef):
                watchers.append(item)
        self.transitions = tuple(transitions)
        self.immediates = tuple(immediates)
        self.watchers = tuple(watchers)
        self.invoke_source = invoke_source
        self.invoke_kind = invoke_kind  # 0: none, 1: fn, 2: child machine
        self.is_final = (len(items) == 0 and invoke_kind == 0)


class CompiledEdge:
    __slots__ = ("event_id", "target_id", "guards", "actions")

    def __init__(self, event_id, target_id, guards, actions):
        self.event_id = event_id
        self.target_id = target_id
        self.guards = guards
        self.actions = actions


class CompiledState:
    __slots__ = ("name", "edge_start", "edge_count", "flags", "watchers", "invoke_source", "invoke_kind")

    def __init__(self, name, edge_start, edge_count, flags, watchers, invoke_source, invoke_kind):
        self.name = name
        self.edge_start = edge_start
        self.edge_count = edge_count
        self.flags = flags
        self.watchers = watchers
        self.invoke_source = invoke_source
        self.invoke_kind = invoke_kind


class MachineDef:
    """Compiled CSR machine definition (integer state/event IDs + flat tuple)."""

    __slots__ = ("initial", "initial_id", "states", "edges", "state_ids", "event_ids")

    def __init__(self, initial, states_dict):
        self.initial = initial
        state_names = tuple(states_dict.keys())
        state_ids = {}
        for i, name in enumerate(state_names):
            state_ids[name] = i

        event_ids = {"done": EV_DONE, "error": EV_ERROR}
        next_ev = 1
        compiled_states = []
        compiled_edges = []

        for name in state_names:
            sdef = states_dict[name]
            start = len(compiled_edges)

            for imm in sdef.immediates:
                compiled_edges.append(
                    CompiledEdge(EV_IMMEDIATE, state_ids[imm.target], imm.guards, imm.actions)
                )

            for tr in sdef.transitions:
                ev_id = event_ids.get(tr.event)
                if ev_id is None:
                    ev_id = next_ev
                    event_ids[tr.event] = ev_id
                    next_ev += 1
                compiled_edges.append(
                    CompiledEdge(ev_id, state_ids[tr.target], tr.guards, tr.actions)
                )

            count = len(compiled_edges) - start
            flags = 0
            if sdef.is_final:
                flags |= FLAG_FINAL
            if sdef.immediates:
                flags |= FLAG_HAS_IMMEDIATE
            if sdef.invoke_kind:
                flags |= FLAG_HAS_INVOKE

            compiled_states.append(
                CompiledState(
                    name, start, count, flags, sdef.watchers, sdef.invoke_source, sdef.invoke_kind
                )
            )

        self.initial_id = state_ids[initial]
        self.states = tuple(compiled_states)
        self.edges = tuple(compiled_edges)
        self.state_ids = state_ids
        self.event_ids = event_ids


def guard(fn):
    return Guard(fn)


def action(fn):
    return Action(fn)


def reduce(fn):
    # Alias: in MicroPython/Python in-place mutation or returned context are both supported
    return Action(fn)


def transition(event, target, *modifiers):
    return TransitionDef(event, target, modifiers)


def immediate(target, *modifiers):
    return TransitionDef(EV_IMMEDIATE, target, modifiers)


def watch_event(selector, event):
    return WatchDef(selector, event)


def state(*items):
    return StateDef(items, None, 0)


def final():
    return StateDef((), None, 0)


def invoke_fn(fn, *items):
    return StateDef(items, fn, 1)


def invoke_machine(machine, *items):
    return StateDef(items, machine, 2)


def create_machine(initial, states):
    return MachineDef(initial, states)


# --- Runtime Service ---


class Service:
    """Lightweight CSR state machine interpreter with epoch guard and bitmask signals."""

    __slots__ = (
        "machine",
        "ctx",
        "current",
        "child",
        "_cur_id",
        "_epoch",
        "_disposed",
        "_on_change",
        "_cleanups",
        "_use_signals",
    )

    def __init__(self, machine, ctx=None, on_change=None, init_event=None, use_signals=True):
        self.machine = machine
        self.ctx = {} if ctx is None else ctx
        self._cur_id = machine.initial_id
        self._epoch = 0
        self._disposed = False
        self._on_change = on_change
        self._cleanups = []
        self._use_signals = use_signals
        if use_signals:
            self.current = Signal(machine.initial)
            self.child = Signal(None)
        else:
            self.current = machine.initial
            self.child = None
        self._enter(machine.initial_id, init_event, is_init=True, notify=False)

    @property
    def epoch(self):
        return self._epoch

    @property
    def is_disposed(self):
        return self._disposed

    def is_final(self):
        return (self.machine.states[self._cur_id].flags & FLAG_FINAL) != 0

    def state_name(self):
        return self.machine.states[self._cur_id].name

    def matches(self, name):
        if self._use_signals:
            return self.current() == name
        return self.current == name

    def _clear(self):
        c = self.child() if self._use_signals else self.child
        if c is not None:
            if self._use_signals:
                self.child(None)
            else:
                self.child = None
            c.dispose()
        if self._cleanups:
            for i in range(len(self._cleanups) - 1, -1, -1):
                self._cleanups[i]()
            self._cleanups.clear()

    def _run_edge(self, edge, ev_payload):
        for g in edge.guards:
            if not g(self.ctx, ev_payload):
                return False
        for act in edge.actions:
            res = act(self.ctx, ev_payload)
            if res is not None:
                self.ctx = res
        return True

    def _enter(self, target_id, ev_payload, is_init, notify):
        global _depth, _active_sub
        if self._disposed:
            return
        if not is_init:
            self._clear()

        steps = 0
        next_id = target_id
        machine = self.machine

        while True:
            self._cur_id = next_id
            self._epoch += 1
            my_epoch = self._epoch
            st = machine.states[next_id]

            if not is_init or steps > 0:
                if self._use_signals:
                    self.current(st.name)
                else:
                    self.current = st.name

            if st.flags & FLAG_HAS_IMMEDIATE:
                moved = False
                for i in range(st.edge_start, st.edge_start + st.edge_count):
                    edge = machine.edges[i]
                    if edge.event_id == EV_IMMEDIATE and self._run_edge(edge, ev_payload):
                        steps += 1
                        if steps > MAX_IMMEDIATE_STEPS:
                            raise RuntimeError("Infinite immediate loop at " + st.name)
                        next_id = edge.target_id
                        moved = True
                        break
                if moved:
                    continue

            if self._use_signals and st.watchers:
                for w in st.watchers:
                    def _make_watcher(watcher, ep):
                        def _watch():
                            val = watcher.selector(self.ctx)
                            if val and not self._disposed and self._epoch == ep:
                                self.send(watcher.event, val)
                        return _watch
                    stop = effect(_make_watcher(w, my_epoch))
                    if self._disposed or self._epoch != my_epoch:
                        stop()
                        return
                    self._cleanups.append(stop)

            if st.flags & FLAG_HAS_INVOKE:
                if st.invoke_kind == 2:
                    child_machine = st.invoke_source
                    child_svc = Service(
                        child_machine,
                        ctx=self.ctx,
                        use_signals=self._use_signals,
                    )
                    if self._use_signals:
                        self.child(child_svc)
                    else:
                        self.child = child_svc
                    if child_svc.is_final():
                        self._resolve_child_done(my_epoch, child_svc)
                        return
                    # Hook child completion
                    orig_on_change = child_svc._on_change

                    def _on_child_change(svc):
                        if orig_on_change is not None:
                            orig_on_change(svc)
                        if not self._disposed and self._epoch == my_epoch and svc.is_final():
                            self._resolve_child_done(my_epoch, svc)

                    child_svc._on_change = _on_child_change
                elif st.invoke_kind == 1:
                    st.invoke_source(self, self.ctx, ev_payload, my_epoch)
            break

        if notify and not self._disposed and self._on_change is not None:
            self._on_change(self)

    def _resolve_child_done(self, expected_epoch, child_svc):
        data = child_svc.ctx
        if self._use_signals:
            self.child(None)
        else:
            self.child = None
        child_svc.dispose()
        self.resolve(expected_epoch, "done", data)

    def send(self, event_name, payload=None):
        if self._disposed:
            return False
        ev_id = self.machine.event_ids.get(event_name)
        if ev_id is not None:
            st = self.machine.states[self._cur_id]
            for i in range(st.edge_start, st.edge_start + st.edge_count):
                edge = self.machine.edges[i]
                if edge.event_id == ev_id:
                    if self._use_signals:
                        global _depth, _active_sub
                        _depth += 1
                        prev = _active_sub
                        _active_sub = None
                        try:
                            if self._run_edge(edge, payload):
                                self._enter(edge.target_id, payload, is_init=False, notify=True)
                                return True
                        finally:
                            _active_sub = prev
                            _depth -= 1
                            if _depth == 0 and _dirty_mask:
                                _flush()
                    else:
                        if self._run_edge(edge, payload):
                            self._enter(edge.target_id, payload, is_init=False, notify=True)
                            return True
        c = self.child() if self._use_signals else self.child
        if c is not None:
            return c.send(event_name, payload)
        return False

    def resolve(self, expected_epoch, event_name, payload=None):
        if self._disposed or self._epoch != expected_epoch:
            return False
        return self.send(event_name, payload)

    def dispose(self):
        if not self._disposed:
            self._disposed = True
            self._epoch += 1
            self._clear()


def interpret(machine, ctx=None, on_change=None, init_event=None, use_signals=True):
    return Service(machine, ctx=ctx, on_change=on_change, init_event=init_event, use_signals=use_signals)

