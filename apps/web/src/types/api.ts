export type BackendStatus = 'UP' | 'OUT_OF_SERVICE'
export type AiEngineStatus = 'NOT_CONFIGURED' | 'AVAILABLE' | 'UNAVAILABLE' | 'DEGRADED'
export type DatabaseStatus = 'UP' | 'DOWN' | 'NOT_CONFIGURED'

export interface HealthResponse {
  status: BackendStatus
}

export interface SystemStatusResponse {
  backend: BackendStatus
  aiEngine: AiEngineStatus
  database: DatabaseStatus
}

export interface ModuleResponse {
  name: string
  status: 'NOT_IMPLEMENTED'
}
