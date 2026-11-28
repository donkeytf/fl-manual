import unittest

import fakeflp

SCRIPT = "Orchestral humanizer.pyscript"


def load(dialog_cls=fakeflp.ScriptDialogCaps, score=None):
    stub = fakeflp.make_stub(dialog_cls, score)
    return fakeflp.load_pyscript(SCRIPT, stub), stub


def N(number, time, length=96, velocity=0.8):
    return {"number": number, "time": time, "length": length, "velocity": velocity}


def params(m, **kw):
    p = dict(m.DEFAULTS)
    p.update(kw)
    return p


class PureLogicTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m, _ = load()

    def melody(self, n=20):
        return [N(48 + (i * 5) % 24, i * 96, 96, 0.3 + 0.02 * i) for i in range(n)]

    def test_deterministic_for_seed(self):
        p = params(self.m, time_ticks=10, vel_amount=10, seed=5)
        a = self.m.humanize(self.melody(), p, 96)
        b = self.m.humanize(self.melody(), p, 96)
        p2 = params(self.m, time_ticks=10, vel_amount=10, seed=6)
        c = self.m.humanize(self.melody(), p2, 96)
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)

    def test_does_not_mutate_input(self):
        notes = self.melody()
        before = [dict(n) for n in notes]
        self.m.humanize(notes, params(self.m, time_ticks=10), 96)
        self.assertEqual(notes, before)

    def test_timing_within_bounds(self):
        notes = self.melody(50)
        out = self.m.humanize(notes, params(self.m, time_ticks=7, seed=3), 96)
        self.assertTrue(any(o["time"] != n["time"] for o, n in zip(out, notes)))
        for o, n in zip(out, notes):
            self.assertLessEqual(abs(o["time"] - n["time"]), 7)

    def test_never_negative_time(self):
        notes = [N(60, i, 96) for i in range(0, 5)]
        out = self.m.humanize(notes, params(self.m, time_ticks=50, seed=1), 96)
        for o in out:
            self.assertGreaterEqual(o["time"], 0)

    def test_velocity_bounded(self):
        vs = [0.0, 1.0, 0.5, 0.98, 0.02] * 10
        notes = [N(60, i * 96, 96, v) for i, v in enumerate(vs)]
        out = self.m.humanize(
            notes, params(self.m, vel_amount=60, phrase_arc=80, seed=2), 96
        )
        for o in out:
            self.assertGreaterEqual(o["velocity"], 0.0)
            self.assertLessEqual(o["velocity"], 1.0)

    def test_length_never_zero(self):
        notes = [N(60 + i, i * 10, 1) for i in range(30)]
        for kw in (
            dict(length_mode=self.m.L_STACCATO, staccato_pct=1),
            dict(length_mode=self.m.L_LEGATO, legato_ticks=0, time_ticks=30),
            dict(length_mode=self.m.L_STACCATO, staccato_pct=100, time_ticks=30),
        ):
            out = self.m.humanize(notes, params(self.m, seed=4, **kw), 96)
            for o in out:
                self.assertGreaterEqual(o["length"], 1)

    def test_chord_group_offsets_together(self):
        notes = [N(48, 0), N(55, 2), N(64, 1), N(48, 96), N(55, 96), N(64, 97)]
        p = params(self.m, time_ticks=20, chord_group=True, chord_tol=3, seed=9)
        out = self.m.humanize(notes, p, 96)
        for grp in ((0, 1, 2), (3, 4, 5)):
            deltas = {out[i]["time"] - notes[i]["time"] for i in grp}
            self.assertEqual(len(deltas), 1)
        # per-note mode separates them
        p2 = params(self.m, time_ticks=20, chord_group=False, seed=9)
        out2 = self.m.humanize(notes, p2, 96)
        deltas2 = {out2[i]["time"] - notes[i]["time"] for i in (0, 1, 2)}
        self.assertGreater(len(deltas2), 1)

    def test_section_lag_lower_later(self):
        notes = [N(36, 960), N(60, 960), N(84, 960)]
        out = self.m.humanize(notes, params(self.m, section_lag=12, time_ticks=0), 96)
        times = [o["time"] for o in out]
        self.assertEqual(times[0], 960 + 12)
        self.assertEqual(times[2], 960)
        self.assertTrue(times[0] > times[1] > times[2])

    def test_group_chords(self):
        self.assertEqual(self.m.group_chords([0, 2, 50, 51, 200], 3), [0, 0, 1, 1, 2])
        self.assertEqual(self.m.group_chords([], 3), [])

    def test_split_phrases(self):
        # quarter notes, then a 2-beat gap (> 1 beat) then more
        times = [0, 96, 192, 480, 576]
        lengths = [96] * 5
        self.assertEqual(self.m.split_phrases(times, lengths, 96, 1.0), [0, 0, 0, 1, 1])
        self.assertEqual(self.m.split_phrases(times, lengths, 96, 3.0), [0, 0, 0, 0, 0])

    def test_phrase_arc_shape(self):
        vels = [0.5] * 8
        ids = [0] * 5 + [1] * 3
        out = self.m.phrase_arc(vels, ids, 20)
        self.assertAlmostEqual(out[0], 0.5)
        self.assertAlmostEqual(out[4], 0.5)
        self.assertAlmostEqual(out[2], 0.7)
        self.assertAlmostEqual(out[6], 0.7)
        self.assertGreater(out[1], out[0])

    def test_phrase_arc_single_note(self):
        self.assertEqual(self.m.phrase_arc([0.5], [0], 20), [0.5])

    def test_legato_overlap_same_voice(self):
        # two voices far apart in pitch, interleaved onsets
        notes = [N(36, 0, 10), N(72, 0, 10), N(37, 100, 10), N(71, 120, 10)]
        p = params(self.m, length_mode=self.m.L_LEGATO, legato_ticks=5, time_ticks=0)
        out = self.m.humanize(notes, p, 96)
        self.assertEqual(out[0]["length"], 100 + 5)  # bass -> next bass
        self.assertEqual(out[1]["length"], 120 + 5)  # treble -> next treble
        self.assertEqual(out[2]["length"], 10)  # last of voice unchanged
        self.assertEqual(out[3]["length"], 10)

    def test_staccato(self):
        p = params(self.m, length_mode=self.m.L_STACCATO, staccato_pct=40)
        out = self.m.humanize([N(60, 0, 100)], p, 96)
        self.assertEqual(out[0]["length"], 60)

    def test_empty(self):
        self.assertEqual(self.m.humanize([], params(self.m), 96), [])


class ApplyTests(unittest.TestCase):
    def run_apply(self, dialog_cls, **ctrl):
        score = fakeflp.Score()
        for i in range(8):
            score.addNote(fakeflp.Note(60 + i, i * 96, 96, 0.5, selected=(i < 6)))
        m, stub = load(dialog_cls, score)
        form = m.createDialog()
        for k, v in ctrl.items():
            form.set(k, v)
        m.apply(form)
        return score

    def test_end_to_end_only_selected_changed(self):
        for cls in (fakeflp.ScriptDialogCaps, fakeflp.ScriptDialogLower):
            score = self.run_apply(cls, **{"Timing +-ticks": 8, "Velocity +-%": 10})
            moved = [score.notes[i].time != i * 96 for i in range(8)]
            self.assertTrue(any(moved[:6]))
            self.assertEqual(moved[6:], [False, False])
            self.assertEqual(score.notes[7].velocity, 0.5)
            for n in score.notes:
                self.assertGreaterEqual(n.time, 0)
                self.assertGreaterEqual(n.length, 1)
                self.assertTrue(0.0 <= n.velocity <= 1.0)

    def test_end_to_end_deterministic(self):
        a = self.run_apply(fakeflp.ScriptDialogCaps, **{"Timing +-ticks": 8})
        b = self.run_apply(fakeflp.ScriptDialogCaps, **{"Timing +-ticks": 8})
        self.assertEqual([n.time for n in a.notes], [n.time for n in b.notes])

    def test_no_selection_uses_all(self):
        score = fakeflp.Score()
        for i in range(4):
            score.addNote(fakeflp.Note(60, i * 96, 96, 0.5))
        m, _ = load(fakeflp.ScriptDialogCaps, score)
        form = m.createDialog()
        form.set("Velocity +-%", 20)
        m.apply(form)
        self.assertTrue(any(n.velocity != 0.5 for n in score.notes))

    def test_no_notes_is_noop(self):
        m, _ = load()
        m.apply(m.createDialog())


if __name__ == "__main__":
    unittest.main()
