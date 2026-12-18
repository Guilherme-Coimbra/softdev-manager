# How the first version was built

The first version was built by an AI coding agent from three documents, kept here as they were:

1. **[`../SPEC.md`](../SPEC.md)**: what the tool must do. It has since been kept up to date as the behaviour grew.
2. **[`PLAN.md`](PLAN.md)**: nine ordered steps, each with the files to touch and the test ids that prove it.
   Tests come first, there are no runtime dependencies, and the agent may not add anything the spec doesn't ask for.
3. **[`REPORT.md`](REPORT.md)** and **[`QUESTIONS.md`](QUESTIONS.md)**: what the agent reported at the end (142
   passing tests) and every place where it found the spec unclear, took the simplest reading and wrote it down.

That first version was a VS Code extension. It grew from there into the standalone app described in the
[README](../../README.md). The README's *What I learned* section covers what happened to the design along the way.
