import {
  AudioLines, Bot, BrainCircuit, Camera, Cloud, Code2, Database, FolderClosed,
  Globe, LayoutDashboard, Plug, RefreshCw, Settings, Shield, ShoppingBag,
  SlidersHorizontal, WandSparkles, Workflow,
} from 'lucide-react'

export const overview = { path: '/', name: 'Overview', icon: LayoutDashboard }
export const settings = { path: '/settings', name: 'Settings', icon: Settings }

export const modules = [
  { path: '/brain', name: 'Shadow Brain', icon: BrainCircuit },
  { path: '/vision', name: 'Shadow Vision', icon: Camera },
  { path: '/voice', name: 'Shadow Voice', icon: AudioLines },
  { path: '/control', name: 'Shadow Control', icon: SlidersHorizontal },
  { path: '/browser', name: 'Shadow Browser', icon: Globe },
  { path: '/memory', name: 'Shadow Memory', icon: Database },
  { path: '/files', name: 'Shadow Files', icon: FolderClosed },
  { path: '/code', name: 'Shadow Code', icon: Code2 },
  { path: '/agents', name: 'Shadow Agents', icon: Bot },
  { path: '/security', name: 'Shadow Security', icon: Shield },
  { path: '/automation', name: 'Shadow Automation', icon: Workflow },
  { path: '/connect', name: 'Shadow Connect', icon: Plug },
  { path: '/sync', name: 'Shadow Sync', icon: RefreshCw },
  { path: '/cloud', name: 'Shadow Cloud', icon: Cloud },
  { path: '/studio', name: 'Shadow Studio', icon: WandSparkles },
  { path: '/marketplace', name: 'Shadow Marketplace', icon: ShoppingBag },
]
