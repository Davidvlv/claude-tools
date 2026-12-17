---
name: haiku-worker
description: Hand mechanical work to background Haiku workers throughout a task, one job per unit and as many jobs as the work has, and get back only their results. Use before handing any work to a Haiku worker, and for every long test, build or diagnostic run, log read, search across several files, code map and edit to a written spec. Keep every judgment and decision yourself.
---

# haiku-worker

A Haiku worker is the `haiku-worker` subagent: Haiku with shell and file tools, whose own definition says what it may change and how it reports. Workers do the mechanical work of the whole task, so its output stays out of your context. You keep every judgment: choosing an approach, shaping an interface, ruling on a finding, judging whether a criterion is met, and every choice about how something looks or feels.

## What goes to a worker

Each of these is a job for a worker, every time it comes up in the task:

1. a test, build, lint or diagnostic run that prints more than about 300 lines;
2. reading a log, or any other output you did not write;
3. a search across several files or folders, and a map of code you will read or change next;
4. reading a file you will not change, to learn a fact from it;
5. an edit that carries out a change you have written down as a spec.

Run yourself a single command that prints less, a single `Grep` or `Glob` whose answer decides your next step, and reads of the files you are about to change.

A worker runs only work that ends inside one foreground command, within the Bash tool's 10-minute limit.

A run that may outlive one foreground command, such as a long suite, build or test run, is yours. Start it in your own background (`run_in_background: true`) with its output redirected to a log file, wait for it as Wait says, then hand a worker that log to digest. A background command ends with the agent that started it, and a worker returns without waiting for one, so a long run handed to a worker dies unfinished, whatever its brief says about waiting. When a worker reports that its command outlived one foreground call, run that command yourself this way.

## Start a job

Start each job with one Agent call: `subagent_type: haiku-worker:haiku-worker` (the plugin's agent), `run_in_background: true`. Start every independent job at once. Jobs that run at the same time share no file, so one job's edits never overwrite another's.

The prompt is the worker's whole brief, because it has none of this conversation. It names:

1. the folder to work in;
2. for an edit: the files it may change, the exact change, any test you wrote that it must not edit, and the test command to run afterwards;
3. for any other job: the exact question or command, the output to report, and any limit from your own instructions that its run must keep, such as a memory cap or one process at a time;
4. for a job started again after an interruption: that the working tree may hold its partial changes, to be continued, not redone.

Put a long spec in a file in your scratchpad or the system temp folder, and name that file in the prompt. Start and stop long-lived servers yourself.

## Wait

A worker, and a background command of your own, reports only through a notification, which arrives between your tool calls. While one runs, do the other work your task needs; never make up work to fill a wait.

When your next step needs its result:

1. In a `claude -p` session, wait within the turn, because the session ends when its turn ends. Run `node "${CLAUDE_PLUGIN_ROOT}/skills/haiku-worker/wait.mjs" --minutes 2` with the Bash `timeout` at `600000`, and repeat until the notification arrives. For a background command of your own, whose output file stays empty until it ends because its output goes to the log, add `--file <its output file>` and use calls of up to `--minutes 10`; the call returns as soon as any named file is non-empty.
2. In any other session, end the turn; the notification starts your next one.

## Check the result

1. After an edit, run `git status --short` and `git diff --stat` and compare them with the files the job could change and the paths it reported. Revert a changed path that is outside that list, that no other open job owns and that you did not edit. Check any other unexpected path by hand, so your own work and another job's are never undone.
2. Read the diff and run its test. Fix small misses yourself.
3. A `FAIL` or `ERROR` is a report, not a diagnosis: find the cause yourself.
4. When a worker fails or returns nothing usable, start the job once more with its brief corrected for what went wrong. When that fails too, do the job yourself.
