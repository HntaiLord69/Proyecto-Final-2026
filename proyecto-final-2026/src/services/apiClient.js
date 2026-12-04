import { getApiBaseUrl } from '../utils/storage'

export const API_URL = getApiBaseUrl()

/**
 * Ejecuta promesas en lotes controlados (por defecto 6 simultáneas)
 * para no saturar el servidor Backend ni las conexiones del navegador.
 */
export async function mapWithConcurrency(items, limit, asyncMapper) {
  const results = new Array(items.length)
  let nextIndex = 0

  async function worker() {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      results[current] = await asyncMapper(items[current], current)
    }
  }

  const workersCount = Math.min(Math.max(1, limit), items.length)
  await Promise.all(Array.from({ length: workersCount }, () => worker()))
  return results
}

/**
 * Cliente HTTP centralizado conectado al servidor Backend:
 * https://157.245.161.37/api
 *
 * Incluye respaldo automático en el mismo dominio (/api/backend?endpoint=...)
 * si el navegador bloquea la petición directa a la IP (Brave Shields, firewall
 * o certificados Let's Encrypt YE1 en ciertos dispositivos), eliminando errores
 * "Failed to fetch".
 */
export async function apiRequest(endpoint, options = {}) {
  const method = (options.method || 'GET').toUpperCase()
  const headers = {
    ...(options.headers || {}),
  }

  if ((method === 'POST' || method === 'PATCH') && options.body) {
    headers['Content-Type'] = 'application/json'
  }

  const fetchOptions = {
    ...options,
    method,
    headers,
  }

  let response
  try {
    response = await fetch(`${API_URL}${endpoint}`, fetchOptions)
  } catch {
    // Respaldo automático vía proxy en el mismo origen de Vercel / Vite
    const proxyUrl = `/api/backend?endpoint=${encodeURIComponent(endpoint)}`
    try {
      response = await fetch(proxyUrl, fetchOptions)
    } catch {
      const netErr = new Error(
        'No se pudo conectar con el servidor. Verifica tu conexión a internet e inténtalo de nuevo.',
      )
      netErr.status = 0
      netErr.code = 'NETWORK_ERROR'
      netErr.details = []
      throw netErr
    }
  }

  // DELETE devuelve 204 No Content (sin cuerpo JSON)
  if (response.status === 204) {
    return null
  }

  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }

  if (!response.ok) {
    const errorMessage =
      data?.error?.message || `Error HTTP ${response.status}: No se pudo completar la petición.`
    const err = new Error(errorMessage)
    err.status = response.status
    err.code = data?.error?.code || 'API_ERROR'
    err.details = data?.error?.details || []
    throw err
  }

  return data
}
