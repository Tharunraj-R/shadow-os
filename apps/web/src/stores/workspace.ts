import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createTask, recordActivity } from '../services/task'
import type { Activity, Preferences, Task } from '../types/workspace'

interface Workspace {
  draft: string
  setDraft: (draft: string) => void
  collapsed: boolean
  preferences: Preferences
  tasks: Task[]
  activity: Activity[]
  toggleSidebar: () => void
  setPreference: (key: keyof Preferences, value: boolean) => void
  addTask: (title: string) => void
  toggleTask: (id: string) => void
  editTask: (id: string, title: string) => void
  deleteTask: (id: string) => void
}

export const useWorkspace = create<Workspace>()(persist((set) => ({
  draft: '',
  setDraft: (draft) => set({ draft }),
  collapsed: false,
  preferences: { compact: false, reduceMotion: false },
  tasks: [],
  activity: [],
  toggleSidebar: () => set((state) => ({ collapsed: !state.collapsed })),
  setPreference: (key, value) => set((state) => ({
    preferences: { ...state.preferences, [key]: value },
  })),
  addTask: (title) => {
    const trimmed = title.trim()
    if (!trimmed) return
    const task = createTask(trimmed)
    set((state) => ({
      tasks: [...state.tasks, task],
      activity: recordActivity(`Created task: ${task.title}`, state.activity),
    }))
  },
  editTask: (id, title) => set((state) => {
    const task = state.tasks.find((item) => item.id === id)
    if (!task || task.title === title) return state
    return {
      tasks: state.tasks.map((item) => item.id === id ? { ...item, title } : item),
      activity: recordActivity(`Edited task: ${title}`, state.activity),
    }
  }),
  deleteTask: (id) => set((state) => {
    const task = state.tasks.find((item) => item.id === id)
    if (!task) return state
    return {
      tasks: state.tasks.filter((item) => item.id !== id),
      activity: recordActivity(`Deleted task: ${task.title}`, state.activity),
    }
  }),
  toggleTask: (id) => set((state) => {
    const task = state.tasks.find((item) => item.id === id)
    if (!task) return state
    return {
      tasks: state.tasks.map((item) => item.id === id ? { ...item, done: !task.done } : item),
      activity: recordActivity(`${task.done ? 'Reopened' : 'Completed'} task: ${task.title}`, state.activity),
    }
  }),
}), {
  name: 'shadow-os-workspace',
  partialize: ({ draft, collapsed, preferences, tasks, activity }) => ({ draft, collapsed, preferences, tasks, activity }),
}))
