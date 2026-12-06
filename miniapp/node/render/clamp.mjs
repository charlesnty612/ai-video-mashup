// 转场时长硬上限：不得长于最短片段，且每段至少留一帧。
// 闸门（validatePlan）与渲染兜底（clampTransition）共用此口径，避免两处漂移。
export function transitionUpperBound(clipDurationsSec, fps) {
  const list = Array.isArray(clipDurationsSec)
    ? clipDurationsSec.filter((x) => typeof x === 'number' && isFinite(x) && x > 0)
    : [];
  if (list.length < 2) return 0;
  if (!(typeof fps === 'number') || fps <= 0 || !isFinite(fps)) return 0;
  const upper = Math.min(...list) - 1 / fps;
  return upper > 0 ? upper : 0;
}

// 渲染侧兜底钳制：闸门已拒绝越界编排，此处仅防御性收口（如旧任务续跑）。
export function clampTransition(requestedSec, clipDurationsSec, fps) {
  const upper = transitionUpperBound(clipDurationsSec, fps);
  if (upper <= 0) return 0;
  if (!(typeof requestedSec === 'number') || !isFinite(requestedSec) || requestedSec <= 0) return 0;
  const frames = Math.floor((Math.min(requestedSec, upper) + Number.EPSILON) * fps);
  return frames >= 1 ? frames / fps : 0;
}
