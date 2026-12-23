import { Tenant, TenantModule } from '../models';

export interface CoverageZone {
  id: string;
  name: string;
  department: string;
  latitude: number;
  longitude: number;
  zoom: number;
}

/** Capacidades estandar de cable de fibra optica soportadas en trazados. */
export type FiberStrandCount = 4 | 6 | 8 | 12 | 24 | 48 | 96;

export const FIBER_STRAND_COUNTS: readonly FiberStrandCount[] = [4, 6, 8, 12, 24, 48, 96];

export interface FiberColorSpec {
  index: number; // 1..12 (TIA/EIA-598-C)
  name: string;
  hex: string;
  textColor: string;
  borderHex?: string;
}

/** Codigo estandar TIA/EIA-598-C de 12 colores para hilos y buffers de fibra optica. */
export const FIBER_COLOR_CODE: readonly FiberColorSpec[] = [
  { index: 1, name: 'Azul', hex: '#2563eb', textColor: '#ffffff' },
  { index: 2, name: 'Naranja', hex: '#f97316', textColor: '#ffffff' },
  { index: 3, name: 'Verde', hex: '#16a34a', textColor: '#ffffff' },
  { index: 4, name: 'Cafe', hex: '#92400e', textColor: '#ffffff' },
  { index: 5, name: 'Gris', hex: '#64748b', textColor: '#ffffff' },
  { index: 6, name: 'Blanco', hex: '#f8fafc', textColor: '#0f172a', borderHex: '#94a3b8' },
  { index: 7, name: 'Rojo', hex: '#dc2626', textColor: '#ffffff' },
  { index: 8, name: 'Negro', hex: '#111827', textColor: '#ffffff', borderHex: '#475569' },
  { index: 9, name: 'Amarillo', hex: '#eab308', textColor: '#0f172a' },
  { index: 10, name: 'Violeta', hex: '#7c3aed', textColor: '#ffffff' },
  { index: 11, name: 'Rosa', hex: '#ec4899', textColor: '#ffffff' },
  { index: 12, name: 'Aqua', hex: '#06b6d4', textColor: '#0f172a' },
];

export interface FiberStrandOption {
  /** Numero consecutivo del hilo en el cable (1..strandCount). */
  strandNumber: number;
  /** Numero de tubo/buffer (1..8). Para cables <= 12 hilos siempre es 1. */
  tubeNumber: number;
  /** Color del tubo/buffer (para cables >= 24 hilos). */
  tubeColor: FiberColorSpec;
  /** Color del hilo dentro del tubo (1..12 TIA-598). */
  strandColor: FiberColorSpec;
  /** Etiqueta legible para tablas, popups y selector. */
  label: string;
}

export interface FiberTubeGroup {
  tubeNumber: number;
  tubeColor: FiberColorSpec;
  strands: FiberStrandOption[];
}

export interface CoverageNodeMeta {
  /** Distingue subtipos extendidos (Mufla guardada como POP y Antena guardada como TOWER en dd_ms_network). */
  kind?: 'MUFLA' | 'ANTENNA';
  /** Descripcion de fusiones / empalmes dentro de la Mufla o Caja NAP. */
  fusionNotes?: string;
  /** Capacidad del cable de fibra asociado a la Caja NAP (4, 6, 8, 12, 24, 48 o 96 hilos). */
  strandCount?: FiberStrandCount;
  /** Numero de hilo (1..strandCount) fusionado para alimentar la Caja NAP. */
  strandNumber?: number;
}

export interface CoverageLinkMeta {
  /** Distingue enlaces inalambricos de Linea de vista (Torre <-> Antena) frente a trazados de fibra optica. */
  kind?: 'LINE_OF_SIGHT';
  /** Cantidad de hilos del cable de fibra optica en este trazado. */
  strands?: FiberStrandCount;
  /** Notas tecnicas del enlace (ej. frecuencia, canal, senal estimada). */
  notes?: string;
}

export interface CoverageZonesConfig {
  zones: CoverageZone[];
  /** Mapa de nodeId -> zoneId */
  nodeZones: Record<string, string>;
  /** Metadatos extendidos por nodo (Mufla, color de hilo NAP, notas de fusiones). */
  nodeMeta: Record<string, CoverageNodeMeta>;
  /** Metadatos extendidos por trazado de fibra (cantidad de hilos 4..96). */
  linkMeta: Record<string, CoverageLinkMeta>;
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

export function isValidStrandCount(value: unknown): value is FiberStrandCount {
  return typeof value === 'number' && (FIBER_STRAND_COUNTS as readonly number[]).includes(value);
}

/**
 * Construye los grupos de tubos y colores de hilos segun el estandar TIA/EIA-598-C
 * para cables de 4, 6, 8, 12, 24, 48 o 96 hilos.
 */
export function buildFiberTubeGroups(strandCount: FiberStrandCount): FiberTubeGroup[] {
  const strandsPerTube = strandCount <= 12 ? strandCount : 12;
  const tubeCount = Math.max(1, Math.ceil(strandCount / strandsPerTube));
  const groups: FiberTubeGroup[] = [];

  for (let t = 0; t < tubeCount; t++) {
    const tubeNumber = t + 1;
    const tubeColor = FIBER_COLOR_CODE[t % FIBER_COLOR_CODE.length];
    const strands: FiberStrandOption[] = [];

    for (let s = 0; s < strandsPerTube; s++) {
      const strandNumber = t * strandsPerTube + s + 1;
      if (strandNumber > strandCount) {
        break;
      }
      const strandColor = FIBER_COLOR_CODE[s % FIBER_COLOR_CODE.length];
      const label =
        tubeCount > 1
          ? `Tubo ${tubeNumber} (${tubeColor.name}) · Hilo ${strandNumber} (${strandColor.name})`
          : `Hilo ${strandNumber} · ${strandColor.name}`;
      strands.push({
        strandNumber,
        tubeNumber,
        tubeColor,
        strandColor,
        label,
      });
    }
    groups.push({ tubeNumber, tubeColor, strands });
  }
  return groups;
}

export function resolveFiberStrand(
  strandCount: FiberStrandCount,
  strandNumber: number | null | undefined,
): FiberStrandOption | null {
  if (!strandNumber || strandNumber < 1 || strandNumber > strandCount) {
    return null;
  }
  const groups = buildFiberTubeGroups(strandCount);
  for (const g of groups) {
    const found = g.strands.find((s) => s.strandNumber === strandNumber);
    if (found) {
      return found;
    }
  }
  return null;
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

function sanitizeNodeMeta(raw: Partial<CoverageNodeMeta> | null | undefined): CoverageNodeMeta | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const out: CoverageNodeMeta = {};
  if (raw.kind === 'MUFLA' || raw.kind === 'ANTENNA') {
    out.kind = raw.kind;
  }
  if (typeof raw.fusionNotes === 'string' && raw.fusionNotes.trim()) {
    out.fusionNotes = raw.fusionNotes.trim();
  }
  const count = Number(raw.strandCount);
  if (isValidStrandCount(count)) {
    out.strandCount = count;
    const strand = Number(raw.strandNumber);
    if (Number.isInteger(strand) && strand >= 1 && strand <= count) {
      out.strandNumber = strand;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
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

  const nodeMeta: Record<string, CoverageNodeMeta> = {};
  if (raw?.nodeMeta && typeof raw.nodeMeta === 'object') {
    for (const [nodeId, meta] of Object.entries(raw.nodeMeta)) {
      const clean = sanitizeNodeMeta(meta);
      if (clean) {
        nodeMeta[nodeId] = clean;
      }
    }
  }

  const linkMeta: Record<string, CoverageLinkMeta> = {};
  if (raw?.linkMeta && typeof raw.linkMeta === 'object') {
    for (const [linkId, meta] of Object.entries(raw.linkMeta)) {
      if (!meta || typeof meta !== 'object') {
        continue;
      }
      const cleanLink: CoverageLinkMeta = {};
      if (meta.kind === 'LINE_OF_SIGHT') {
        cleanLink.kind = 'LINE_OF_SIGHT';
      } else {
        const strands = Number(meta.strands);
        if (isValidStrandCount(strands)) {
          cleanLink.strands = strands;
        }
      }
      if (typeof meta.notes === 'string' && meta.notes.trim()) {
        cleanLink.notes = meta.notes.trim();
      }
      if (Object.keys(cleanLink).length > 0) {
        linkMeta[linkId] = cleanLink;
      }
    }
  }

  return { zones, nodeZones, nodeMeta, linkMeta };
}

/** Lee la configuracion de cobertura guardada en el backend (`tenant_module.config.coverageConfig`). */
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
  return { zones: [{ ...DEFAULT_COVERAGE_ZONE }], nodeZones: {}, nodeMeta: {}, linkMeta: {} };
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

/**
 * Calcula el siguiente nombre incremental para una Mufla:
 * `MUFLA 001`, `MUFLA 002`, ...
 */
export function computeNextMuflaName(existingMuflas: readonly { name: string }[]): string {
  let maxNumber = existingMuflas.length;
  for (const item of existingMuflas) {
    const match = item.name.trim().match(/^MUFLA[\s\-_]*0*(\d+)\b/i);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNumber) {
        maxNumber = parsed;
      }
    }
  }
  return `MUFLA ${String(maxNumber + 1).padStart(3, '0')}`;
}
