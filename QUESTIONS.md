# Open questions

Where `SPEC.md` was unclear or seemed incomplete, the simplest reading was taken,
it is marked here, and the work went on (as the plan asks). Each item says what the
spec/plan said, what was done instead, and why.

1. **`deriveStatus` cannot see `paused` or the last stream growth.**
   SPEC §6 fixes the signature `deriveStatus(snapshot, pipeline, runs, liveRunIds,
   now, quietMinutes)`, but §6 also requires row 6 (`issue.json.paused`) and
   `quiet` ("the live run's `stream.jsonl` has not grown for `quietMinutes`"), and
   neither is reachable from those arguments. Taken: an optional seventh argument
   `{ paused?: boolean; streamLastWriteAt?: Record<runId, ISO time> }`.

2. **`buildTimeline` cannot recognise handoff comments.**
   SPEC §9.1 writes `buildTimeline(snapshot, runs)`, but a handoff comment is only
   a handoff comment if its stage name is a stage of the pipeline (§6). Taken: a
   third argument, the pipeline, plus an optional `now` for the duration of a live
   run.

3. **`runId` has one-second resolution.**
   SPEC §5 fixes the format `<UTC start as YYYYMMDDTHHMMSSZ>-<stage>`, so two runs
   of the same stage for the same issue that start inside the same second would
   share an id and a folder. Taken: keep the format, and when the folder already
   exists append `-2`, `-3`, … (`20261111T093000Z-test-2`). This only happens in
   tests. In the orchestrator, live runs are keyed by issue **and** run id, since
   two *different* issues can legitimately have the same run id in the same second.

4. **"Check every 2 seconds" (§7.2 step 4) versus "polling is one `gh` call"
   (§7.1).** The liveness check also runs as the first step of every poll cycle,
   in addition to the two-second timer. Without it a run that ended just before a
   poll would only be noticed two seconds later, and `run --once` would be slow.
   The two-second timer still runs for quiet periods.

5. **Which files the `.vsix` ships.**
   PLAN step 9 says to ship only `dist/`, `examples/`, `README.md`,
   `CHANGELOG.md`, `LICENSE` and `package.json`. The activity-bar view container
   declared in the manifest needs an icon file, so `resources/icon.svg` is shipped
   too. Sourcemaps are not generated, so `dist/` holds only the two bundles.

6. **"Commented example" configuration (§9.2, Open configuration).**
   JSON has no comments, so a file created by *Open configuration* is not valid
   JSON until the user removes the `//` lines. Taken literally as the plan says;
   the config loader reports the file as invalid JSON until it is edited.

7. **S6.6 counts calls, not writes.**
   PLAN S6.6 says the retry "completes all three writes". The fake `gh` records
   every invocation, including the one it rejects, so the test asserts four
   recorded calls (a rejected comment plus the three writes) and that exactly one
   comment exists on the issue.

8. **`--once` needs the loop to stop starting runs.**
   "Stop after one run ends" is not expressible through the public CLI surface
   alone: the poll that follows the run would start the next stage. Taken: an
   internal `Orchestrator.stopStarting()` that the `run --once` handler calls when
   the first run ends. It is not a new option.

9. **A WIP refusal is not derivable from GitHub.**
   SPEC §7.6 says the issue "shows `deferred` with the reason `<column>` is at its
   limit (<count>/<limit>)", but §6 derives `deferred` only from a declined run.
   Taken: when the pre-check refuses, the orchestrator remembers the reason per
   issue and shows `deferred` with it until the stage changes or a run starts.

10. **`meta.json` `profile` is always present in §5, but it can be empty.**
    With no `defaultProfile`, no `stages.<name>.profile` and no per-issue override,
    there is no profile; the field is then absent instead of an empty string (an
    empty profile name would be a lie about the session's environment).

11. **§9.1 shows `blocked: needs human action` although PLAN S8.1 says the
    description is `<status>: <stage>`.** Taken: the §9.1 wording for `blocked`
    (and the reason for `invalid`/`deferred`), the stage elsewhere.

12. **A repair or classification that fails on the `gh` call.**
    §7.1 says a failed `gh` call "is logged, shown as a warning on the issue, and
    retried at the next poll; it never changes state". Taken: a failed repair is
    remembered and retried at the next poll (S6.6), and a run whose *after*
    snapshot could not be read is kept unclassified and classified at the next
    poll instead of being repaired blindly.
