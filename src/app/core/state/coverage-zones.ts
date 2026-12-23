import { Tenant, TenantModule } from '../models';

export interface CoverageZone {
  id: string;
  name: string;
  department: string;
  latitude: number;
  longitude: number;
  zoom: number;
}

export interface CoverageZonesConfig {
  zones: CoverageZone[];
  /** Mapa de nodeId -> zoneId */
  nodeZones: Record<string, string>;
}

/** Zona inicial por defecto: Providencia, Narino, Colombia. */
export const DEFAULT_COVERAGE_ZONE: CoverageZone = {
  id: 'providencia-narino',
  name: 'Providencia',
  department: 'Narino',
  latitude: 1.239,
  longitude: -77.5974,
  zoom: 15,
};

const STORAGE_PREFIX = 'dd_coverage_zones:';

function storageKey(tenantSlug: string | null | undefined): string {
  return `${STORAGE_PREFIX}${tenantSlug || 'default'}`;
}

function sanitizeZone(raw: Partial<CoverageZone> | null | undefined, index: number): CoverageZone | null {
  if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) {
    return null;
  }
  const lat = Number(raw.latitude);
  const lon = Number(raw.longitude);
  const zoom = Number(raw.zoom);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    return null;
  }
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `zona-${index + 1}`;
  return {
    id,
    name: raw.name.trim(),
    department: typeof raw.department === 'string' ? raw.department.trim() : '',
    latitude: Number(lat.toFixed(6)),
    longitude: Number(lon.toFixed(6)),
    zoom: Number.isFinite(zoom) ? Math.min(18, Math.max(10, Math.round(zoom))) : 15,
  };
}

export function sanitizeCoverageZonesConfig(
  raw: Partial<CoverageZonesConfig> | null | undefined,
): CoverageZonesConfig {
  const zones: CoverageZone[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw?.zones)) {
    raw.zones.forEach((z, idx) => {
      const clean = sanitizeZone(z, idx);
      if (clean && !seen.has(clean.id)) {
        seen.add(clean.id);
        zones.push(clean);
      }
    });
  }
  if (zones.length === 0) {
    zones.push({ ...DEFAULT_COVERAGE_ZONE });
    seen.add(DEFAULT_COVERAGE_ZONE.id);
  }

  const nodeZones: Record<string, string> = {};
  if (raw?.nodeZones && typeof raw.nodeZones === 'object') {
    for (const [nodeId, zoneId] of Object.entries(raw.nodeZones)) {
      if (typeof zoneId === 'string' && seen.has(zoneId)) {
        nodeZones[nodeId] = zoneId;
      }
    }
  }
  return { zones, nodeZones };
}

/** Lee la configuracion de zonas de cobertura guardada en el backend (`tenant_module.config.coverageConfig`). */
export function extractTenantCoverageZones(tenant: Tenant | null | undefined): CoverageZonesConfig | null {
  if (!tenant?.modules?.length) {
    return null;
  }
  for (const mod of tenant.modules) {
    const raw = mod.config?.['coverageConfig'];
    if (raw && typeof raw === 'object') {
      return sanitizeCoverageZonesConfig(raw as Partial<CoverageZonesConfig>);
    }
  }
  return null;
}

/** Modulo donde se guarda `coverageConfig` en el backend (prefiere `network`). */
export function pickNetworkConfigModule(tenant: Tenant | null | undefined): TenantModule | null {
  if (!tenant?.modules?.length) {
    return null;
  }
  return (
    tenant.modules.find((m) => m.config?.['coverageConfig'] !== undefined) ??
    tenant.modules.find((m) => m.moduleKey === 'network') ??
    tenant.modules[0] ??
    null
  );
}

export function cacheCoverageZones(
  tenantSlug: string | null | undefined,
  config: CoverageZonesConfig,
): CoverageZonesConfig {
  const clean = sanitizeCoverageZonesConfig(config);
  try {
    localStorage.setItem(storageKey(tenantSlug), JSON.stringify(clean));
  } catch {
    // Almacenamiento local no disponible
  }
  return clean;
}

export function loadCoverageZones(
  tenantSlug: string | null | undefined,
  tenant?: Tenant | null,
): CoverageZonesConfig {
  const fromBackend = extractTenantCoverageZones(tenant);
  if (fromBackend) {
    return cacheCoverageZones(tenantSlug, fromBackend);
  }
  try {
    const raw = localStorage.getItem(storageKey(tenantSlug));
    if (raw) {
      return sanitizeCoverageZonesConfig(JSON.parse(raw) as Partial<CoverageZonesConfig>);
    }
  } catch {
    // Almacenamiento local no disponible
  }
  return { zones: [{ ...DEFAULT_COVERAGE_ZONE }], nodeZones: {} };
}

export function zoneDisplayName(zone: Pick<CoverageZone, 'name' | 'department'>): string {
  return zone.department ? `${zone.name}, ${zone.department}` : zone.name;
}

export function resolveNodeZoneId(nodeId: string, config: CoverageZonesConfig): string {
  const assigned = config.nodeZones[nodeId];
  if (assigned && config.zones.some((z) => z.id === assigned)) {
    return assigned;
  }
  return config.zones[0]?.id ?? DEFAULT_COVERAGE_ZONE.id;
}

export function slugifyZoneId(name: string, existingIds: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'zona';
  if (!existingIds.has(base)) {
    return base;
  }
  let n = 2;
  while (existingIds.has(`${base}-${n}`)) {
    n++;
  }
  return `${base}-${n}`;
}

/**
 * Calcula el siguiente nombre incremental para una Caja NAP:
 * `CAJA 001`, `CAJA 002`, `CAJA 003`, ...
 * Respeta tanto la cantidad actual de cajas como el numero mas alto existente
 * con prefijo `CAJA 00X` para nunca repetir consecutivos.
 */
export function computeNextNapBoxName(existingNaps: readonly { name: string }[]): string {
  let maxNumber = existingNaps.length;
  for (const nap of existingNaps) {
    const match = nap.name.trim().match(/^CAJA[\s\-_]*0*(\d+)\b/i);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNumber) {
        maxNumber = parsed;
      }
    }
  }
  return `CAJA ${String(maxNumber + 1).padStart(3, '0')}`;
}
