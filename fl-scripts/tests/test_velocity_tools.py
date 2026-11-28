import unittest

import fakeflp

SCRIPT = "Velocity tools.pyscript"


def load(dialog_cls=fakeflp.ScriptDialogCaps):
    stub = fakeflp.make_stub(dialog_cls)
    return fakeflp.load_pyscript(SCRIPT, stub), stub


class PureLogicTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m, _ = load()

    def assertAlmost(self, got, want):
        self.assertEqual(len(got), len(want))
        for g, w in zip(got, want):
            self.assertAlmostEqual(g, w)

    def test_scale(self):
        self.assertAlmost(self.m.scale([0.4, 0.8], 50), [0.2, 0.4])

    def test_scale_clamps_high_and_low(self):
        self.assertAlmost(self.m.scale([0.5, 0.9], 400), [1.0, 1.0])
        self.assertAlmost(self.m.scale([0.5], 0), [0.0])

    def test_compress_and_expand(self):
        self.assertAlmost(self.m.compress([0.2, 0.8], 0.5, 50), [0.35, 0.65])
        self.assertAlmost(self.m.compress([0.2, 0.8], 0.5, 100), [0.2, 0.8])
        self.assertAlmost(self.m.compress([0.4, 0.9], 0.5, 200), [0.3, 1.0])
        self.assertAlmost(self.m.compress([0.1], 0.5, 300), [0.0])

    def test_randomise_seeded_and_bounded(self):
        vels = [0.5] * 50
        a = self.m.randomise(vels, 10, 7)
        b = self.m.randomise(vels, 10, 7)
        c = self.m.randomise(vels, 10, 8)
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)
        self.assertTrue(all(0.4 - 1e-9 <= v <= 0.6 + 1e-9 for v in a))
        self.assertGreater(len(set(a)), 1)

    def test_randomise_zero_amount_is_identity_and_clamps(self):
        self.assertAlmost(self.m.randomise([0.3, 0.7], 0, 1), [0.3, 0.7])
        out = self.m.randomise([0.0, 1.0] * 20, 100, 3)
        self.assertTrue(all(0.0 <= v <= 1.0 for v in out))

    def test_ramp_up_down_and_degenerate(self):
        self.assertAlmost(self.m.ramp([0, 50, 100], 20, 100), [0.2, 0.6, 1.0])
        self.assertAlmost(self.m.ramp([0, 100], 100, 0), [1.0, 0.0])
        self.assertAlmost(self.m.ramp([10, 10], 30, 90), [0.3, 0.3])
        self.assertEqual(self.m.ramp([], 30, 90), [])

    def test_ramp_is_independent_of_input_order(self):
        self.assertAlmost(self.m.ramp([100, 0, 50], 0, 100), [1.0, 0.0, 0.5])

    def test_accent_by_beat_position(self):
        # ppq 96, 4/4 bar = 384
        times = [0, 96, 48, 384]
        got = self.m.humanize_accent(times, [0.5] * 4, 96, 384, 20)
        self.assertAlmost(got, [0.7, 0.6, 0.4, 0.7])

    def test_accent_clamps(self):
        got = self.m.humanize_accent([0, 48], [0.95, 0.05], 96, 384, 40)
        self.assertAlmost(got, [1.0, 0.0])

    def test_transform_unknown_mode(self):
        with self.assertRaises(ValueError):
            self.m.transform(99, [0], [0.5], {}, 96, 384)


class ApplyEndToEndTests(unittest.TestCase):
    def build(self, dialog_cls=fakeflp.ScriptDialogCaps):
        m, stub = load(dialog_cls)
        score = stub.score
        # time, velocity
        for t, v in [(0, 0.8), (96, 0.6), (48, 0.4), (384, 0.8)]:
            score.addNote(fakeflp.Note(60, t, velocity=v))
        return m, score

    def run_script(self, m, **opts):
        form = m.createDialog()
        for k, v in opts.items():
            form.set(k, v)
        m.apply(form)

    def vels(self, score):
        return [round(n.velocity, 6) for n in score.notes]

    def test_scale_all_notes_when_none_selected(self):
        m, score = self.build()
        self.run_script(m, Mode=0, **{"Scale %": 50})
        self.assertEqual(self.vels(score), [0.4, 0.3, 0.2, 0.4])

    def test_selection_only(self):
        m, score = self.build()
        score.notes[1].selected = True
        self.run_script(m, Mode=0, **{"Scale %": 50})
        self.assertEqual(self.vels(score), [0.8, 0.3, 0.4, 0.8])

    def test_ramp_by_time_not_by_index(self):
        m, score = self.build()
        self.run_script(m, Mode=3, **{"Ramp start %": 0, "Ramp end %": 100})
        # notes at 0, 96, 48, 384
        self.assertEqual(self.vels(score), [0.0, 0.25, 0.125, 1.0])

    def test_accent(self):
        m, score = self.build()
        self.run_script(m, Mode=4, **{"Accent %": 20})
        self.assertEqual(self.vels(score), [1.0, 0.7, 0.3, 1.0])

    def test_compress(self):
        m, score = self.build()
        self.run_script(
            m, Mode=1, **{"Centre % (compress)": 60, "Compress % (100 = off, >100 expands)": 0}
        )
        self.assertEqual(self.vels(score), [0.6] * 4)

    def test_random_seeded_reproducible_and_clamped(self):
        m, score = self.build()
        self.run_script(m, Mode=2, **{"Random +-%": 30, "Random seed": 5})
        first = self.vels(score)
        m2, score2 = self.build()
        self.run_script(m2, Mode=2, **{"Random +-%": 30, "Random seed": 5})
        self.assertEqual(first, self.vels(score2))
        self.assertTrue(all(0.0 <= v <= 1.0 for v in first))
        self.assertNotEqual(first, [0.8, 0.6, 0.4, 0.8])

    def test_lowercase_api_casing(self):
        m, score = self.build(fakeflp.ScriptDialogLower)
        self.run_script(m, Mode=0, **{"Scale %": 100})
        self.assertEqual(self.vels(score), [0.8, 0.6, 0.4, 0.8])

    def test_empty_score_is_noop(self):
        m, stub = load()
        form = m.createDialog()
        m.apply(form)
        self.assertEqual(stub.score.noteCount, 0)

    def test_time_signature_34_bar(self):
        m, stub = load()
        stub.score.tsnum = 3
        stub.score.addNote(fakeflp.Note(60, 288, velocity=0.5))  # bar 2 downbeat
        self.run_script(m, Mode=4, **{"Accent %": 20})
        self.assertEqual(self.vels(stub.score), [0.7])


if __name__ == "__main__":
    unittest.main()
