import os
import sys
import unittest

_MP_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "targets", "micropython")
)
if _MP_DIR not in sys.path:
    sys.path.insert(0, _MP_DIR)

from signalfsm import (
    action,
    batch,
    computed,
    create_machine,
    effect,
    final,
    guard,
    immediate,
    interpret,
    invoke_fn,
    invoke_machine,
    reduce,
    signal,
    state,
    transition,
    untrack,
    watch_event,
)


class TestSignalFSMMicroPython(unittest.TestCase):
    def test_bitmask_signals_over_100_subscribers_and_diamonds(self):
        a = signal(1)
        b = computed(lambda: a() + 1)
        c = computed(lambda: a() * 2)
        root = computed(lambda: b() + c())

        results = [0] * 110
        runs = [0]
        stops = []

        for i in range(110):
            def make_cb(idx):
                def cb():
                    results[idx] = root()
                    runs[0] += 1
                return cb
            stops.append(effect(make_cb(i)))

        self.assertEqual(runs[0], 110)
        self.assertTrue(all(x == 4 for x in results))  # a=1 -> b=2, c=2 -> root=4

        runs[0] = 0
        with_batch = [0]
        def do_batch():
            a(2)
            a(3)  # b=4, c=6 -> root=10
            with_batch[0] = runs[0]
        batch(do_batch)

        self.assertEqual(with_batch[0], 0)  # Glitch-free until batch exits
        self.assertEqual(runs[0], 110)
        self.assertTrue(all(x == 10 for x in results))

        # Dispose subscriber #95 and verify unlinking
        stops[95]()
        runs[0] = 0
        a(4)  # b=5, c=8 -> root=13
        self.assertEqual(runs[0], 109)
        self.assertEqual(results[95], 10)
        self.assertEqual(results[109], 13)

        for i, stop in enumerate(stops):
            if i != 95:
                stop()

    def test_dynamic_branch_unlinking_and_return_cleanup(self):
        flag = signal(True)
        x = signal(10)
        y = signal(200)
        seen = []
        cleanups = []

        def eff():
            val = x() if flag() else y()
            seen.append(val)
            return lambda: cleanups.append(val)

        stop = effect(eff)
        self.assertEqual(seen, [10])
        x(20)
        self.assertEqual(seen, [10, 20])
        self.assertEqual(cleanups, [10])

        flag(False)
        self.assertEqual(seen, [10, 20, 200])
        x(30)  # Unlinked! Should not re-run effect
        self.assertEqual(seen, [10, 20, 200])
        stop()
        self.assertEqual(cleanups, [10, 20, 200])

    def test_untrack(self):
        s = signal(1)
        seen = []
        stop = effect(lambda: seen.append(untrack(s)))
        s(2)
        self.assertEqual(seen, [1])
        stop()

    def test_csr_machine_in_place_ctx_immediate_and_epoch(self):
        def inc(ctx, ev):
            ctx["count"] += ev or 1

        m = create_machine(
            "idle",
            {
                "idle": state(
                    transition(
                        "ADD",
                        "check",
                        guard(lambda ctx, ev: (ev or 0) > 0),
                        action(inc),
                    )
                ),
                "check": state(
                    immediate("ready", guard(lambda ctx, _ev: ctx["count"] >= 10)),
                    transition("DONE", "finished"),
                ),
                "ready": state(transition("DONE", "finished")),
                "finished": final(),
            },
        )

        svc = interpret(m, ctx={"count": 0}, use_signals=False)
        self.assertEqual(svc.state_name(), "idle")
        self.assertFalse(svc.send("ADD", 0))
        self.assertTrue(svc.send("ADD", 12))
        self.assertEqual(svc.state_name(), "ready")
        self.assertEqual(svc.ctx["count"], 12)

        stale_epoch = svc.epoch - 1
        self.assertFalse(svc.resolve(stale_epoch, "DONE"))
        self.assertTrue(svc.resolve(svc.epoch, "DONE"))
        self.assertTrue(svc.is_final())
        svc.dispose()

    def test_watch_event_and_child_machine(self):
        online = signal(False)
        child = create_machine(
            "step",
            {
                "step": state(transition("FINISH", "done")),
                "done": final(),
            },
        )
        parent = create_machine(
            "waiting",
            {
                "waiting": state(watch_event(lambda _ctx: online(), "ONLINE"), transition("ONLINE", "sub")),
                "sub": invoke_machine(child, transition("done", "complete")),
                "complete": final(),
            },
        )

        svc = interpret(parent, ctx={})
        self.assertEqual(svc.current(), "waiting")
        online(True)
        self.assertEqual(svc.current(), "sub")
        svc.child().send("FINISH")
        self.assertEqual(svc.current(), "complete")
        self.assertTrue(svc.is_final())
        svc.dispose()

    def test_invoke_fn_epoch_cancellation(self):
        saved = []

        def start_async(svc, _ctx, _ev, ep):
            saved.append((svc, ep))

        m = create_machine(
            "loading",
            {
                "loading": invoke_fn(
                    start_async,
                    transition("done", "loaded"),
                    transition("CANCEL", "idle"),
                ),
                "idle": state(),
                "loaded": final(),
            },
        )

        svc = interpret(m, ctx={})
        self.assertEqual(len(saved), 1)
        _, ep = saved[0]
        svc.send("CANCEL")
        self.assertEqual(svc.current(), "idle")
        # Stale async resolution is ignored
        self.assertFalse(svc.resolve(ep, "done"))
        self.assertEqual(svc.current(), "idle")
        svc.dispose()

    def test_signal_peek_equality_nested_batch_and_computed_chain(self):
        base = signal(2)
        c1 = computed(lambda: base() * 3)
        c2 = computed(lambda: c1() + 1)

        seen = []
        stop = effect(lambda: seen.append((c2(), base.peek(), c1.peek())))
        self.assertEqual(seen, [(7, 2, 6)])

        # Writing same value is a no-op
        base(2)
        self.assertEqual(seen, [(7, 2, 6)])

        # Nested batch defers until outermost batch exits
        def outer():
            def inner():
                base(4)
            batch(inner)
            self.assertEqual(len(seen), 1)
            base(5)
        batch(outer)
        self.assertEqual(seen, [(7, 2, 6), (16, 5, 15)])

        # Idempotent dispose
        stop()
        stop()
        base(10)
        self.assertEqual(seen, [(7, 2, 6), (16, 5, 15)])

    def test_reduce_on_change_matches_and_unknown_events(self):
        changes = []
        m = create_machine(
            "idle",
            {
                "idle": state(
                    transition(
                        "INC",
                        "active",
                        reduce(lambda ctx, ev: {"n": ctx["n"] + (ev or 1)}),
                    )
                ),
                "active": state(transition("RESET", "idle")),
            },
        )

        svc = interpret(
            m,
            ctx={"n": 1},
            on_change=lambda s: changes.append((s.state_name(), s.ctx["n"])),
            use_signals=True,
        )
        self.assertEqual(changes, [])
        self.assertTrue(svc.matches("idle"))
        self.assertFalse(svc.send("UNKNOWN"))
        self.assertTrue(svc.send("INC", 4))
        self.assertTrue(svc.matches("active"))
        self.assertEqual(svc.ctx, {"n": 5})
        self.assertEqual(changes, [("active", 5)])

        # Dispose blocks send/resolve and is idempotent
        ep = svc.epoch
        svc.dispose()
        svc.dispose()
        self.assertTrue(svc.is_disposed)
        self.assertFalse(svc.send("RESET"))
        self.assertFalse(svc.resolve(ep, "RESET"))
        self.assertFalse(svc.resolve(svc.epoch, "RESET"))

    def test_infinite_immediate_loop_raises(self):
        m = create_machine(
            "start",
            {
                "start": state(transition("GO", "loop")),
                "loop": state(immediate("loop")),
            },
        )
        svc = interpret(m, ctx={}, use_signals=False)
        self.assertTrue(svc.matches("start"))
        with self.assertRaises(RuntimeError):
            svc.send("GO")
        svc.dispose()

    def test_child_cancellation_and_immediate_final_child(self):
        child_stay = create_machine("wait", {"wait": state(transition("PING", "wait"))})
        child_instant = create_machine(
            "entry",
            {
                "entry": state(immediate("done")),
                "done": final(),
            },
        )
        parent = create_machine(
            "idle",
            {
                "idle": state(
                    transition("RUN_STAY", "running_stay"),
                    transition("RUN_INSTANT", "running_instant"),
                ),
                "running_stay": invoke_machine(
                    child_stay,
                    transition("CANCEL", "cancelled"),
                    transition("done", "finished"),
                ),
                "running_instant": invoke_machine(
                    child_instant,
                    transition("done", "finished"),
                ),
                "cancelled": final(),
                "finished": final(),
            },
        )

        # Leaving invoke_machine state disposes active child
        svc1 = interpret(parent, ctx={})
        self.assertTrue(svc1.send("RUN_STAY"))
        c1 = svc1.child()
        self.assertIsNotNone(c1)
        self.assertFalse(c1.is_disposed)
        self.assertTrue(svc1.send("CANCEL"))
        self.assertTrue(c1.is_disposed)
        self.assertIsNone(svc1.child())
        self.assertTrue(svc1.is_final())
        svc1.dispose()

        # Child that reaches final synchronously on entry completes parent immediately
        svc2 = interpret(parent, ctx={})
        self.assertTrue(svc2.send("RUN_INSTANT"))
        self.assertEqual(svc2.current(), "finished")
        self.assertIsNone(svc2.child())
        self.assertTrue(svc2.is_final())
        svc2.dispose()


if __name__ == "__main__":
    unittest.main()

