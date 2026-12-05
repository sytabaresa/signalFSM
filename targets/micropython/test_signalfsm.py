import unittest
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


if __name__ == "__main__":
    unittest.main()

