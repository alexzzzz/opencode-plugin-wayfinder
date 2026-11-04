# Coding standards

The judgement calls a reviewer agent enforces. Anything a machine can decide lives in `bun run typecheck`, `bun run verify`, or CI, not here.

## A check reads through the interface it checks

A check calls the module and asserts on what comes back: a drawn frame, a painting, a rectangle, a routed edge. Recomputing the number the module would have computed makes the check agree with its own copy, and it stays green when the module changes underneath it.

When a check needs a fact the interface does not return, add the fact to the interface, so the panel and the check cross the same seam. `scripts/frame.ts` reads a painting; `scripts/verify-gaps.ts` reads the gaps out of a layout.

The rule bites in `scripts/verify-*`: a helper that copies the wire router's cell occupancy, or re-derives the width formula of a box, is a finding even when the check passes.

## A recorded artifact has a command that writes it

`notes/frames.txt` is the picture this repository reads changes against. `bun run frames` regenerates it, so a claim that the drawing did not change is the empty `git diff` after that command.

An artifact no command writes drifts silently, and every diff against it proves nothing. When a change adds a recorded file, add the command that writes it in the same change.
