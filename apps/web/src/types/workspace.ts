export interface Preferences {
  compact: boolean
  reduceMotion: boolean
}

export interface Task {
  id: string
  title: string
  done: boolean
}

export interface Activity {
  id: string
  text: string
  at: number
}
