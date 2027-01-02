"""Run Freefall UI regressions on an isolated Android emulator with both demo APKs installed."""
import argparse
import re
import subprocess

CASES = (
    "lateEditorCannotOverwritePhoneDictation",
    "phoneDictationAppendsToLastEditInSameFrame",
    "computerDictationKeepsTheLastEdit",
    "continuousDictationKeepsTheLastEdit",
    "lateEditorCommitCannotChangeAnOpenFreefallReview",
    "stalledPhoneDictationReleasesTheEditorAndRejectsLateWords",
    "declineFreefallMicKeepsShare",
    "stopFreefallDuringRecognitionAndSwitchTarget",
    "continuousDictationKeepsTalkingAfterNoise",
    "hideDuringDictationPreservesOnlyRecognizedWords",
    "macQuestionChangesWithOpenConfirmation",
    "reconnectNeverReusesAnEarlierScreenDraft",
    "literalCopyAfterWindowsRefusalOrUnverifiedFinish",
    "waitForFreefallExitBeforeOfferingAnotherCommand",
)
RUNNER = "vip.fengzhu.bridge.demo.test/androidx.test.runner.AndroidJUnitRunner"
SUITE = "vip.fengzhu.bridge.SkydiveInstrumentedTest"


def passed(name, output):
    # A failed assertion can still exit adb with 0. Skipped assumptions can
    # even print OK. Require one start and one actual success for this case.
    lines = output.splitlines()
    return (
        f"INSTRUMENTATION_STATUS: test={name}" in lines
        and [line for line in lines if line.startswith("INSTRUMENTATION_STATUS_CODE:")]
        == ["INSTRUMENTATION_STATUS_CODE: 1", "INSTRUMENTATION_STATUS_CODE: 0"]
        and "OK (1 test)" in lines
        and "INSTRUMENTATION_CODE: -1" in lines
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("serial", help="isolated emulator serial such as emulator-5554")
    parser.add_argument("--case", choices=CASES, help="run only this test")
    args = parser.parse_args()
    if not re.fullmatch(r"emulator-[0-9]+", args.serial):
        parser.error("Use a disposable emulator, not a phone.")

    def shell(*command, timeout=10):
        return subprocess.check_output(
            ["adb", "-s", args.serial, "shell", *command],
            encoding="utf-8", errors="replace", timeout=timeout,
        )

    if shell("getprop", "ro.hardware").strip() != "ranchu":
        parser.error("Expected an Android emulator.")
    if f"instrumentation:{RUNNER} (target=vip.fengzhu.bridge.demo)" not in shell("pm", "list", "instrumentation").splitlines():
        parser.error("Install the khLink demo and its androidTest APK first.")

    failed = []
    for name in (args.case,) if args.case else CASES:
        output = shell("am", "instrument", "-w", "-r", "-e", "displayId", "0",
                       "-e", "isolatedAvd", "yes", "-e", "class", f"{SUITE}#{name}", RUNNER, timeout=120)
        if passed(name, output):
            print("PASS", name, flush=True)
        else:
            failed.append(name)
            print("FAIL", name, output, flush=True)
    if failed:
        raise SystemExit("Failed or skipped: " + ", ".join(failed))


if __name__ == "__main__":
    main()
