# FUTURE_REVIEW_PRO.md — Phase 5.5 (parked; do not read or build before Gate 1)

## Reconciliation addendum (22 Dec 2026)

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where the text below disagrees with it, it wins.** This file stays parked. MASTER takes from it only: **R2**, the comparison viewer, planned in a file written during P3 and built in P7-A (L-Must), and drawings on video frames in P7-A (L-Should). R1 and R3 to R7 are after launch. "Phase 5.5" below is not a phase of the master plan.

---

Everything here assumes ARCHITECTURE.md v1.1 invariants. Competitive claims below are **hypotheses to validate with pilot users**, not facts.

## Success metric
Median time from "review requested" to final approval, compared with the pilot's pre-Codec baseline (target: ≥30% lower). Measured from outbox events.

## R1. Frame-accurate stepping & timecode
- Decide per fixture result whether hls.js + rVFC meets "±0 frame on supported browsers" for CFR proxies; if not, evaluate WebCodecs-based stepping (decode with `VideoDecoder` over the CFR proxy) for the *paused* review state.
- Drop-frame timecode display for 29.97/59.94; VFR source handling (store source timing, display against CFR proxy mapping); frame-step keys (←/→), J/K/L shuttle.
- Notes: rVFC `mediaTime` is the frame PTS and is the identification key; callbacks can be missed under main-thread load and Chromium may present one frame ahead of audio-clock `currentTime` — the validation suite (burned-in frame numbers, Chromium + WebKit) gates the "frame-accurate" label.

## R2. Comparison viewer
Side-by-side and A/B toggle of two versions, synced playhead by frame, optional difference mode; carries `compare={versionId}` in the URL. Needs both versions on identical CFR timing; if fps differ, disable sync and say why.

## R3. Range comments & carry-over checklist
Range comments use `frame..frame_end`. "Carry over" creates **linked checklist items** on the new version referencing the original comment ID; originals are never moved or re-timed (D8). Reviewer sees "3 of 5 previous notes addressed" with manual tick by reviewer.

## R4. Spec QC (FFmpeg)
- Versioned **QC profile** per project/client (resolution, aspect ratio, fps, codec, loudness target via `ebur128`, black frames, silence).
- **Spec snapshot** stored on each version at QC time (profile id + version + results) so later profile edits don't rewrite history.
- Blocking (D4): resolution/aspect-ratio mismatch blocks *Request review*; everything else warns. PM override with reason (audited).
- Runs in the sandboxed worker (ARCHITECTURE §9.3); `qc_status` is a third independent field on versions.

## R5. Marker export
Export comments as Premiere/Resolve/FCP markers (EDL/CSV/XML/`.fcpxml`) mapping frame → timecode using the version's rational fps and `pts_offset_ms`. Test against each NLE's import with fixtures.

## R6. Watermarks (D5)
Per-link opt-in; default ON for Presentation links. Dynamic overlay (name/email/date) burned at playback authorization level or client overlay + server logging. Documented as deterrent/accountability, **not DRM**.

## R7. Safe zones, waveform, multi-approver extras
Safe-zone overlays (title/action, platform UI for 9:16); wavesurfer waveform from worker-generated peaks; approver reminders and digest emails; reviewer workload view.

## R8. Gate for starting this phase
Gate 1 passed; pilot users confirm top-3 needs; Phase 5 decision (chat first or review-pro first) made by the owner.
