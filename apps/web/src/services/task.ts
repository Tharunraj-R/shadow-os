import type { Activity, Task } from '../types/workspace'

export function createTask(title: string): Task {
  return { id: crypto.randomUUID(), title, done: false }
}

export function recordActivity(text: string, history: Activity[]): Activity[] {
  return [{ id: crypto.randomUUID(), text, at: Date.now() }, ...history].slice(0, 20)
}
