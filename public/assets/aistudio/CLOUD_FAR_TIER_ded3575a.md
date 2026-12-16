# Cloud change needed: accept back-bench (FAR_AGGREGATED) evidence

Edge Agent 1.5.x recognises back-bench faces that are 32–54 px wide. No single frame is
trusted at that size. The agent averages the seat's face embeddings over time (template
aggregation) and confirms only when the averaged face passes 3 separate evaluations.

Today the cloud's `arcface-v3` validation appears to require `face_size_px >= 55`. Those
events therefore go to **Pending Review** with "Local evidence does not meet face-size,
similarity or margin requirements".

## What the agent sends for these events
```
diagnostics.recognition_tier    = "FAR_AGGREGATED"
diagnostics.aggregated_samples  = <embeddings averaged, ≥ 5>
diagnostics.face_size_px        = 32..54
diagnostics.samples[]           = 3..5 items, all the SAME student_id,
                                  each { score ≥ 0.48, margin ≥ 0.10, aggregated: true,
                                         face_size_px, observed_at }
diagnostics.evidence_window_s   ≤ 180 and ≥ (recognition_time − oldest observed_at)
```

## Proposed cloud rule (add next to the 55–99 px rule)
Accept an event automatically when **all** of these hold:
- `recognition_tier == "FAR_AGGREGATED"` and `32 <= face_size_px < 55`
- at least **3** samples, all with the event's `student_id`, each with `aggregated == true`
- every sample: `score >= 0.48` and `margin >= 0.10`
- samples fall inside `evidence_window_s`, and `evidence_window_s <= 180`
- no sample in the window names a different student

Otherwise keep sending the event to Review, as today. Faces under 32 px are never sent.

Recommended: show "Back bench (aggregated)" in the Review/Register UI for these events, and
calibrate for a few days against teacher attendance before enabling auto-marking.
