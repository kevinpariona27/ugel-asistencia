export function transition(current, action, actor, at) {
  const status =
    current.status === "draft" && action === "submit" && actor === "Director" ? "submitted" :
    current.status === "submitted" && action === "resolve" && actor === "Personal" ? "resolved" :
    null;
  return status ? { status, history: [...current.history, { actor, at, action }] } : current;
}
