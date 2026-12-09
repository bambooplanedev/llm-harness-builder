**English** · [Українська](web-ui.uk.md)

# Web UI

    npx llm-harness-builder serve [--port 7331] [--no-open]

Running the package with no command does the same. The page has two tabs:

- **Workbench** runs one harness on a folder and shows its trace. The current turn streams live:
  `<think>` and the answer appear as they are generated, with a rough `~N tok` counter. The trace
  keeps one `llm_response` per turn; the live text is not saved. An open run's header names its harness, its model and
  why it ended, with PASS or FAIL after Check or on an example; the bar under it shows the run's own context window,
  **Load … into the form** puts its harness back in the form, and × or Esc closes a finished run. `⇄` on another
  run's card in the Runs list sets each request of the open run against the same-numbered request of that run. A step
  that needs your yes (bash under "ask before running bash", an MCP server, a prompt hook, `loop.untilBash`) waits in
  the trace with **Allow** and **Deny**. ⌘↵ or Ctrl+↵ in Task runs, as Run does. Names on the form carry hover hints, in English or
  Ukrainian: **Settings**, at the right of the tabs, picks the page's language (the browser's by
  default). Names of fields stay English, as in the harness file and the CLI.
  **Request preview**, in the pane beside the form while no run is open or while **Edit next run** composes the next one, right under the Run row, shows the first request a run would send and what the form
  changes in it against the harness as loaded or saved, before any run. The server builds it with
  the code a run uses and starts nothing for it. It only names what a run alone knows: the tools
  and instructions of MCP servers, the prompt hook's output, the folder's notes, and, until `↻`
  has asked the server, which knobs the model takes. A tool whose description changed shows as
  `~ tool bash` with no detail; the whole request below the diff has it. The preview reads no key,
  so a key's value typed into a prompt shows as typed. A run sends it the same way: the
  `[redacted]` in a trace is about the trace.
  - **Composing.** The preview is headed, summarised in a line (tools, messages) and keeps its JSON
    folded. When Run cannot start, the Run row says "Run needs: …" and what is missing; ⌘↵ is in Run's
    title.
  - **Reading a run.** The reason `final` is neutral grey: green is for PASS only, and `final` says
    the model stopped, not that the work is right. The header says why a run ended (for example,
    aborted while waiting for the model at turn 3), and so does the heading of a run opened on the
    Bench tab; on a card in the Runs list the chip of `max_turns`, `repeat_loop`, `parse_failed` or
    `proxy_stopped` explains itself on hover. A run that ended on its `loop.untilBash` check, or that a
    bench checked, carries PASS or FAIL beside its reason in the Runs list and the header; a final
    answer nothing checked reads `final · unchecked`, and the Runs filter finds all three. A run
    checked where the page cannot read the verdict (an evolve run, a bench whose JSON is elsewhere)
    keeps a plain `final`. The
    harness's own notes in a tool result (`note: identical call #N`, `note: miss #N`) get a row
    tagged `harness` under it. For an abort or an error, read the trace. While a run
    is open, Workdir and Task fold into one row above the run's head: **Edit next run**, the next run's
    task and **Run next** (what Run still needs is its hover until you compose), and closing the run brings
    them back. The draft and To Workbench notices wait for the composer too. Opening a run folds the form this way, so the trace gets the room. **Hide form** folds the form column to a narrow strip, so the trace gets the room;
    the button then reads **Show form**. The Run row stays in view while no run is open or a run can
    be aborted; otherwise the run's header does. **Save as** asks before it overwrites a harness of
    the same name, ignoring case.
  - **Keeping your work.** The browser keeps the form, with the Workdir and Task text, as a draft for this tab, on disk, until the tab is
    closed; a reload brings it back with a notice and **Discard**, which asks first. Keys, MCP tokens,
    MCP env and headers are never kept in a draft: enter them again before you save. While the form
    differs from the harness as loaded or saved, **unsaved changes** shows beside the Harness picker and
    closing the page asks first; after a save, **Saved harnesses/<name>.json** shows until your next edit.
    **Save as**, or ⌘S / Ctrl+S, writes `harnesses/<name>.json`. It asks before replacing a file in three
    cases: a name you did not load, ignoring case; the loaded name when the file changed on disk since you
    loaded it; and the loaded name when that cannot be checked. ⌘S does nothing while a save is running, on a held key, or while the MCP servers box holds invalid JSON. It never says Saved when the write failed. A name is 1 to 64 Latin letters,
    digits, `_`, `.` or `-`, not dots alone; another is refused before anything is sent. A failed Save as or load is said under the name row, a failed Browse or
    Create demo project under Workdir, and anything else in the Run row; each goes on that action's next success.
  - **The address.** The tab, the open run, the open bench, its picked base and a pinned trace live in the page's query
    (`?tab=bench`, `run`, `bench`, `base`, `trace`), so a reload or a link comes back to them. `run`, `bench` and `trace` are used only
    when the server's own list has them, and `tab` only when it names one of the four tabs; a malformed value is removed from the address at load. The
    example run and example bench are never in the address, and `bench` and `base` are not written in film mode.
    Pages are sent with `x-frame-options: DENY`, so they cannot be framed.
- **Bench** shows a `bench` run, whether it is still going in another terminal or finished long ago:
  its table, the live trace of the run in flight, and **Run bench again**, which repeats it into a
  new JSON. Before it starts, the page shows what the recorded harnesses run without asking (MCP
  servers, `loop.untilBash`, a prompt hook, the variables in `tools.bashEnv`) and which model, address
  and key each one uses, and starts once you tick the box under that text and press Start. Press `⇄` on a run to compare it with the open one — which config knobs differ, the
  per-turn path of both with the first divergence marked, and the time and tokens each turn cost.

![The Bench tab on the example bench shipped with the package: two harnesses on one task, and a passing run compared with a failing one](screenshot.png)

A bench says whether it is alive: running (the server's own bench, or a file written within the
timeout plus a minute), stopped, or no run in progress. **Stop bench** asks first, and the live row
is a status line, not a question. Errors show at the top of the right pane. With no bench open,
the page offers the example bench and your newest one. The bench list closes once you pick a
bench, **Hide runs** / **Show runs** folds the runs list of an open bench (in film mode, opening a
bench folds it), and each card in it shows the bench's task and each harness's result. Bench keeps your
place across tabs and stops polling while another tab of the page is shown; a hidden browser page
still polls every 30 s.

A bench head is the file's name. Under it, one sentence answers the bench: which harnesses pass more or less
often than the base (with p), which are not told apart from it, or that the base never finished a run. A file that stopped before its last run says "not finished" (or
"stopped" when it was stopped) and "Ended at {done} of {n} runs", and **Open latest bench** opens
the newest file. **Run bench again** has a **runs per harness** box beside it in the head; n goes into the consent's
text, so a yes to one n does not start another, and is sent only when it differs from the bench's
own. The line under the head says what the bench's own n can tell apart; a different n in the box
says what that n could tell, beside the box. A number outside 1 to 50, other than the bench's own, is said wrong
there and Run bench again waits; a refused start is said right under the head. Where two harnesses are not told apart, the vs column
says how many runs each would need ("needs ~N runs each"), and a base whose every run aborted or
errored reads "base never finished". A finished run shows its answer and its check line under its
head; a run that did not end `final` shows its last reply instead, labelled so. Durations read
"88 s" under two minutes and "4 min 12 s" above. The context bar is labelled
with the history, last request and budget, is 4 px tall, turns warn-coloured from 90 % of the
budget and red with "over by N tok" past it. A run cut off by the timeout reads `aborted
(timeout)`, and for a killed run the page offers a `mv -n` command to copy that recovers its
trace. Cards and the trace state the analysis in words: the turn of the first stub, the first
edit, a loop on a path with its kinds of failed edit, a reread, an unanswered last request.

The open run has a heading with its verdict, why it ended, **To Workbench** and ×. **To Workbench**
loads that run's harness and backend as a copy and keeps your workdir; a notice names what was
loaded and what replaced your backend (kind, host, model, and the key's env name when it is a valid
name: a pasted key is never shown). The table has a **vs** column, its head naming the base (**vs tuned**): base is
the first harness on the same model, unless the radio button in another row's vs cell made that row the base (one per model, kept in the
address as row numbers, `base=2`: the rows stay put, and vs, the brackets, p, the per-PASS columns and the CLI text all follow it; another
file starts over). A row reads base, not told apart, or higher/lower with a p-value. The rate cell
prints its interval under the band, and on the other rows marks the base's interval with brackets
`[ ]`. **More columns** adds the plain table's columns, drops those
that are all `-` and scrolls the table to them; a shade at the table's right edge says columns go on past it; **What the columns mean** lists every visible header with its hint and the Wilson
note.

`⇄`, named "Compare with the open run", opens the Diff and scrolls it into view. The Diff leads with
the turn-by-turn path, folds the config past 3 knobs, calls the sides A and B and keeps them in view
while you scroll, and folds the rest into one row once one side has ended. Esc closes the Diff
first, then the open run; a second click on the open card unpins it.

Above every trace a strip shows one column per request, its height the prompt tokens and its
colours the layers; a click opens that turn. Each request in the trace carries the same split as a
line: system prompt, tool descriptions, history and tool results, measured in characters and
scaled to the server's `prompt_tokens`. When the server sent no usage the count is an estimate and
starts with "≈". In prompted mode the tool descriptions are part of the system text, so the two
show as one `system + tools` layer, and the results it sends back as user text still count as tool
results. Anthropic thinking blocks are counted in no layer, and the line says so.

- **Reach.** In every tab the first Tab stops at **Skip to content**, which jumps to the tab's panel. After the tab bar come
  the per-tab links: in the Workbench **Skip to task** (the Task box, or **Edit next run** while a run is open) and
  **Skip to runs**; in the Bench **Skip to content** lands on the main pane, past the bench list, and **Skip to results** on the table. Tabs, form,
  stage and run list are landmarks (navigation, region, main, complementary), and the tab you are on is marked current.
  The Runs list is one Tab stop: Tab reaches one card (the one last focused, else the open run's, else the first) and its
  `⇄` and A/B, and ↑ ↓ Home End move between cards. **Settings → Keyboard shortcuts** (off by default: single keys) adds `/`
  for the Runs filter and j/k for the next and previous run; they are not taken from a field or a dialog.
- **Field hint.** Focusing a form control shows its hover hint in a strip at the foot of the form column, so it is
  in view without scrolling; a control the strip would cover scrolls up above it, and the strip is invisible while
  nothing is focused. A preset's receipt and **Undo** sit under the preset buttons, a family's under the family
  buttons. The system prompt box grows with its text, up to half the screen.
- **Names per run.** On a Runs card, `⇄`, A and B are named for the run (harness and start time, or its task when it has
  no harness), and in the Bench table `⇄` is named by harness and round. A and B show on hover or focus of the
  card and stay once set. `⇄` and the A/B marks compare differently: `⇄` sets two runs against each other, A/B groups N
  runs against M. Above the list, **A: n** and **B: n** show only that side's runs (press again for all of them),
  **Clear** takes every mark off (its **Undo** puts them back until the next mark), and the marks outlive a reload of the tab (a run no longer listed loses its mark).
- **Anatomy colours.** System and tools, which every turn repeats, are two greys; history and tool results, the layers
  that grow, are plum and teal, hues that none of the PASS, warning, error or link colours use, with or without red-green colour blindness. Any two
  layers differ in lightness too, since any two can touch (tools is empty in prompted mode, history can be thin), so a
  reader who does not see the hues still tells them apart, and a 1 px gap separates them. A jump from the strip to a turn lights that turn for 1.2 s, unless the browser asks for reduced motion.
- **Trace.** A reply's thinking is its own row, folded as "thinking · N lines"; the latency is shown once, not
  on the reply. The request and the response each carry a caption above their JSON, and a turn's sources fold
  as "sources (N)". **↑ overview**, at the top of a turn's raw request / response fold and shown only when the strip exists, scrolls back to it.
- **Lists.** The Bench picker reads **Your benches** / **Example bench**. The Runs list also offers **Example runs**
  (the recorded PASS run), and a filter that matches nothing offers **Clear**. Settings, Start here and the Bench picker
  keep their English captions under Ukrainian.

`?film=1` (for example `http://127.0.0.1:7331/?film=1`) is for filming or showing the screen:
larger, higher-contrast type, a form column that narrows before the stage does (to 300px), and model names, server addresses and paths under /tmp, /Users,
/home, /var, /private replaced on display. The trace files are not changed. It is a convenience for showing a screen, **not a privacy guard**: text it does
not recognise still shows, and an approval shows its command exactly as it will run. **Settings** has
the same switch, **Film mode**: it writes `film=1` to the address and drops `bench=` and `base=`. Film covers
Workbench and Bench, and also hides Evolve's repo row and Proxy's upstream.

On a first open, with no runs yet, **Start here** (always English), under the request preview, walks through three steps: open a
recorded PASS run and a FAIL one, open the example bench, then make a run of your own. **Example bench →** above
the Runs list, and **Example bench** on the Bench tab, open the bench that ships with the package: read-only, no model needed.

- **Create demo project** makes a fresh copy of the demo task in a temp folder and points the
  workdir at it; after the run, **Check** runs `node --test` on the code the model wrote and shows
  PASS or FAIL. The verdict is shown on the page only, never written to the trace.
- **Advanced** folds the rarer knobs of the form. Nothing is removed, and the fold shows how many of
  them are set. Each shipped harness carries a `description`, shown beside the picker.
- **New bench** on the Bench tab starts a bench from the page: harnesses from `./harnesses`, a task,
  `--n`, and the model of the Workbench form. It takes the open bench's place; **Cancel**, Esc or a pick
  in the bench list brings that bench back. When a picked harness has MCP servers, `loop.untilBash`,
  a prompt hook or `tools.bashEnv`, the page first shows what will run without asking and starts once
  you tick the box. **Stop bench** stops it the way Ctrl-C does: the
  finished runs stay in the JSON.
  Up to 8 harnesses can be picked, with a filter box; the demo harnesses come first, then the
  server's list in order. The task has a one-line description and, for tasks with a size, a size
  hint (such as "number of buggy units, 1-N"). With no model picked it says "Pick a model in
  Workbench". Runs default to 5 per harness, and a live line says what that n can tell apart:
  3 runs cannot tell two harnesses apart whatever they score (it takes at least 4), 5 runs only
  5/5 against 0/5, and 10 runs a PASS gap of 6 at the ends (6/10 against 0/10) or 7 or more
  anywhere. A
  warning names the task and the number of runs. Start names everything it waits for at once (a model,
  a harness, runs per harness from 1 to 50), and a failed start lists its errors.

Every run, from the UI or the CLI, is kept in `./runs/*.jsonl`. Start `serve` from the same
directory to browse them, and reload the list after a CLI run. On every start `serve` adds the shipped
`harnesses/` that are missing from its working directory and never overwrites an existing file; `bench` and `demo` fall back to the package's file.
