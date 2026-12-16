# Cloud rule: accept back-bench (FAR_AGGREGATED) evidence

Trishul Edge Agent 1.5.x recognises back-bench faces that are 32–54 px wide. No single frame is
trusted at that size. The agent averages the seat's face embeddings over time (template
aggregation) and confirms only when the averaged face passes 3 separate evaluations.

## What the agent sends for these events
```
diagnostics.recognition_tier    = "FAR_AGGREGATED"
diagnostics.aggregated_samples  = <embeddings averaged, ≥ 3>
diagnostics.face_size_px        = 32..54
diagnostics.samples[]           = 3..5 items, all the SAME student_id,
                                  each { score ≥ 0.40 (or 0.48), margin ≥ 0.10, aggregated: true,
                                         face_size_px, observed_at }
diagnostics.evidence_window_s   ≤ 180 and ≥ (recognition_time − oldest observed_at)
```

## Implemented cloud validation rule
Events are automatically accepted when **all** of these hold:
- `recognition_tier == "FAR_AGGREGATED"` and `32 <= face_size_px < 55`
- at least **3** samples, all with the event's `student_id`, each with `aggregated == true`
- every sample clears the active similarity floor (`>= 0.40` for 70% school match rule, `>= 0.48` default) and `margin >= 0.10`
- samples fall inside `evidence_window_s`, and `evidence_window_s <= 180`
- no sample in the window names a different student

Otherwise events are routed to **Pending Review**. Faces under 32 px are never sent.
