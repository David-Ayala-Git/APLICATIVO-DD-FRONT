import { DatePipe } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { catchError, of } from 'rxjs';

import { AuthApi, CrmApi, NetworkApi } from '../../core/api';
import { AuthService } from '../../core/auth/auth.service';
import {
  Client,
  FiberLink,
  FiberPoint,
  FiberType,
  NapCapacity,
  NapOccupancyStatus,
  NapPortAssignment,
  NetworkNode,
  NodeStatus,
  NodeType,
} from '../../core/models';
import { collection } from '../../core/state/collection';
import {
  CoverageLinkMeta,
  CoverageNodeMeta,
  CoverageZone,
  CoverageZonesConfig,
  DEFAULT_COVERAGE_ZONE,
  FIBER_STRAND_COUNTS,
  FiberStrandCount,
  FiberStrandOption,
  FiberTubeGroup,
  buildFiberTubeGroups,
  cacheCoverageZones,
  computeNextMuflaName,
  computeNextNapBoxName,
  loadCoverageZones,
  pickNetworkConfigModule,
  resolveFiberStrand,
  resolveNodeZoneId,
  slugifyZoneId,
  zoneDisplayName,
} from '../../core/state/coverage-zones';
import { TenantService } from '../../core/state/tenant.service';
import { describeHttpError } from '../../core/ui/http-error';
import { ToastService } from '../../core/ui/toast.service';
import { AsyncStateComponent } from '../../shared/components/async-state.component';
import { ModalComponent } from '../../shared/components/modal.component';
import { PageHeadComponent } from '../../shared/components/page-head.component';
import { StatusBadgeComponent } from '../../shared/components/status-badge.component';
import { TablePagerComponent } from '../../shared/components/table-pager.component';
import { RippleDirective } from '../../shared/directives/ripple.directive';
import { normalize } from '../../shared/format';
import { nodeStatusLabel, nodeTypeLabel } from '../../shared/labels';
import { paginate } from '../../shared/pagination';

type UiNodeType = NodeType | 'MUFLA' | 'ANTENNA';

const NODE_ICONS: Record<UiNodeType, string> = {
  POP: 'fas fa-tower-broadcast',
  NAP: 'fas fa-box',
  MUFLA: 'fas fa-capsules',
  OLT_SITE: 'fas fa-satellite-dish',
  TOWER: 'fas fa-broadcast-tower',
  ANTENNA: 'fas fa-wifi',
};

const NODE_IMAGES: Partial<Record<UiNodeType, string>> = {
  NAP: 'node-nap.svg',
  MUFLA: 'node-mufla.svg',
  OLT_SITE: 'node-olt.svg',
  TOWER: 'node-tower.svg',
  ANTENNA: 'node-antenna.svg',
};

const NODE_COLORS: Record<UiNodeType, string> = {
  POP: '#7c3aed',
  NAP: '#0891b2',
  MUFLA: '#ea580c',
  OLT_SITE: '#2563eb',
  TOWER: '#d97706',
  ANTENNA: '#0284c7',
};

const NAP_OCCUPANCY_COLORS: Record<NapOccupancyStatus, string> = {
  AVAILABLE: '#10b981',
  LOW: '#f59e0b',
  FULL: '#ef4444',
};

const FIBER_META: Record<FiberType, { text: string; badge: string; color: string; weight: number; dashArray?: string }> = {
  TRUNK: { text: 'Troncal / Backbone', badge: 'badge-violet', color: '#7c3aed', weight: 5 },
  DISTRIBUTION: { text: 'Distribucion', badge: 'badge-info', color: '#06b6d4', weight: 4 },
  DROP: { text: 'Derivacion / Acometida', badge: 'badge-success', color: '#10b981', weight: 3, dashArray: '8 6' },
};

/** Providencia, Narino, Colombia (1.2390 N, -77.5974 W). */
const DEFAULT_CENTER: [number, number] = [1.239, -77.5974];
const DEFAULT_ZOOM = 15;

/** Subconjunto minimo de la API global de Leaflet cargada via CDN en index.html. */
interface LeafletTileLayer {
  addTo(map: LeafletMap): this;
  remove(): void;
}
interface LeafletMap {
  setView(center: [number, number], zoom: number): this;
  fitBounds(bounds: [number, number][], options?: { padding?: [number, number]; maxZoom?: number }): this;
  getCenter?(): LeafletLatLng;
  getZoom?(): number;
  closePopup?(): this;
  invalidateSize(): void;
  on(event: string, handler: (e: { latlng: { lat: number; lng: number } }) => void): this;
  remove(): void;
}
interface LeafletLayerGroup {
  clearLayers(): this;
  addTo(map: LeafletMap): this;
}
interface LeafletLatLng {
  lat: number;
  lng: number;
}
interface LeafletInteractiveLayer {
  bindPopup(html: string): this;
  addTo(target: LeafletLayerGroup | LeafletMap): this;
  on(event: string, handler: (e: { latlng?: LeafletLatLng; target: LeafletDraggableMarker }) => void): this;
}
interface LeafletDraggableMarker extends LeafletInteractiveLayer {
  getLatLng(): LeafletLatLng;
}
interface LeafletPolyline extends LeafletInteractiveLayer {
  setLatLngs(latlngs: [number, number][]): this;
}
interface LeafletStatic {
  map(el: HTMLElement, opts?: Record<string, unknown>): LeafletMap;
  tileLayer(url: string, opts?: Record<string, unknown>): LeafletTileLayer;
  layerGroup(): LeafletLayerGroup;
  divIcon(opts: Record<string, unknown>): unknown;
  marker(latlng: [number, number], opts?: Record<string, unknown>): LeafletDraggableMarker;
  polyline(latlngs: [number, number][], opts?: Record<string, unknown>): LeafletPolyline;
  circleMarker(latlng: [number, number], opts?: Record<string, unknown>): LeafletInteractiveLayer;
  DomEvent?: { stopPropagation(e: unknown): void; preventDefault(e: unknown): void };
}

type MapStyleId = 'satellite' | 'streets';

interface MapTileSpec {
  url: string;
  maxZoom: number;
  maxNativeZoom?: number;
  attribution: string;
  opacity?: number;
}

interface MapStyleOption {
  id: MapStyleId;
  label: string;
  icon: string;
  layers: MapTileSpec[];
}

const MAP_STYLES: MapStyleOption[] = [
  {
    id: 'satellite',
    label: 'Satelite',
    icon: 'fas fa-satellite',
    layers: [
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 20,
        maxNativeZoom: 18,
        attribution: 'Tiles &copy; Esri &mdash; World Imagery',
      },
      {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 20,
        maxNativeZoom: 18,
        attribution: '&copy; Esri',
        opacity: 0.95,
      },
    ],
  },
  {
    id: 'streets',
    label: 'Calles',
    icon: 'fas fa-road',
    layers: [
      {
        url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors',
      },
    ],
  },
];

type TypeFilter = UiNodeType | 'ALL';
type StatusFilter = NodeStatus | 'ALL';
type NapFilter = NapOccupancyStatus | 'ALL';
type FiberTypeFilter = FiberType | 'ALL';

export interface NapPortSlot {
  portNumber: number;
  assignment: NapPortAssignment | null;
}

/**
 * Cobertura: mapa interactivo Leaflet en relieve centrado por defecto en
 * Providencia, Narino (Colombia), gestion de nodos, control de cajas NAP
 * (1x8 / 1x16) y trazado de conexiones de fibra optica entre nodos.
 */
@Component({
  selector: 'app-coverage',
  imports: [
    DatePipe,
    ReactiveFormsModule,
    PageHeadComponent,
    StatusBadgeComponent,
    AsyncStateComponent,
    ModalComponent,
    TablePagerComponent,
    RippleDirective,
  ],
  templateUrl: './coverage.component.html',
})
export class CoverageComponent {
  private readonly api = inject(NetworkApi);
  private readonly authApi = inject(AuthApi);
  private readonly auth = inject(AuthService);
  private readonly crm = inject(CrmApi);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(FormBuilder);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly tenantService = inject(TenantService);

  protected readonly canCreateNode = this.tenantService.can('coverage:create_node');
  protected readonly canEditNode = this.tenantService.can('coverage:edit_node');
  protected readonly canMoveNode = this.tenantService.can('coverage:move_node');
  protected readonly canDeleteNode = this.tenantService.can('coverage:delete_node');
  protected readonly canNapPorts = this.tenantService.can('coverage:nap_ports');
  protected readonly canFiberLinks = this.tenantService.can('coverage:fiber_links');

  private readonly mapHost = viewChild<ElementRef<HTMLDivElement>>('mapHost');
  private map: LeafletMap | null = null;
  private markersLayer: LeafletLayerGroup | null = null;
  private fiberLayer: LeafletLayerGroup | null = null;
  private draftFiberLayer: LeafletLayerGroup | null = null;
  private activeTileLayers: LeafletTileLayer[] = [];
  /** Evita que recargas en segundo plano o ediciones reseteen el zoom/posicion elegido por el usuario. */
  private hasInitialFit = false;
  private allowAutoFitOnce = false;
  private lastAutoNodeName = '';

  protected readonly mapStyles = MAP_STYLES;
  protected readonly mapStyle = signal<MapStyleId>('satellite');
  protected readonly mapCollapsed = signal(false);
  protected readonly mapFullPage = signal(false);

  // Zonas / Municipios y metadatos extendidos (Mufla, colores de hilo NAP, hilos de trazados)
  protected readonly zonesConfig = signal<CoverageZonesConfig>({
    zones: [{ ...DEFAULT_COVERAGE_ZONE }],
    nodeZones: {},
    nodeMeta: {},
    linkMeta: {},
  });
  /** 'ALL' muestra todos los municipios; cualquier otro valor filtra estrictamente a ese municipio. */
  protected readonly selectedZoneId = signal<string>('ALL');
  protected readonly zoneModalOpen = signal(false);
  protected readonly editingZone = signal<CoverageZone | null>(null);
  protected readonly searchingZoneCoords = signal(false);
  protected readonly savingZone = signal(false);

  protected readonly nodes = collection(() => this.api.nodes(), [] as NetworkNode[]);
  protected readonly fiberLinks = collection(
    () => this.api.fiberLinks().pipe(catchError(() => of([] as FiberLink[]))),
    [] as FiberLink[],
  );
  protected readonly clients = collection(
    () => this.crm.clients().pipe(catchError(() => of([] as Client[]))),
    [] as Client[],
  );

  protected readonly leafletReady = signal(typeof this.leaflet() !== 'undefined');
  protected readonly pickedCoords = signal<{ lat: number; lon: number } | null>(null);

  // Filtros de nodos
  protected readonly search = signal('');
  protected readonly typeFilter = signal<TypeFilter>('ALL');
  protected readonly statusFilter = signal<StatusFilter>('ALL');
  protected readonly napFilter = signal<NapFilter>('ALL');

  // Filtros de trazados de fibra
  protected readonly linkSearch = signal('');
  protected readonly linkTypeFilter = signal<FiberTypeFilter>('ALL');

  // Modales de nodos / NAP
  protected readonly modalOpen = signal(false);
  protected readonly editing = signal<NetworkNode | null>(null);
  protected readonly deleting = signal<NetworkNode | null>(null);
  protected readonly managingNapId = signal<string | null>(null);
  protected readonly detailNodeId = signal<string | null>(null);
  protected readonly detailLinkId = signal<string | null>(null);
  protected readonly selectedNodeType = signal<UiNodeType>('NAP');
  protected readonly selectedNapCapacity = signal<NapCapacity>(8);
  protected readonly selectedNapStrandCount = signal<FiberStrandCount>(12);
  protected readonly selectedNapTube = signal<number>(1);
  protected readonly selectedNapStrandNumber = signal<number | null>(null);
  protected readonly selectedLinkStrands = signal<FiberStrandCount>(12);
  protected readonly selectedPort = signal('');
  protected readonly clientSearch = signal('');
  protected readonly saving = signal(false);
  protected readonly busyAssignmentId = signal<string | null>(null);

  // Modales y modo de trazado de fibra optica
  protected readonly linkModalOpen = signal(false);
  protected readonly editingLink = signal<FiberLink | null>(null);
  protected readonly deletingLink = signal<FiberLink | null>(null);
  protected readonly tracingFiber = signal(false);
  protected readonly draftWaypoints = signal<FiberPoint[]>([]);
  protected readonly draftFromNodeId = signal('');
  protected readonly draftToNodeId = signal('');
  protected readonly draftFiberColor = signal('#06b6d4');
  protected readonly linkFromSearch = signal('');
  protected readonly linkToSearch = signal('');

  // Modal y filtros de Linea de vista (Torre <-> Antena)
  protected readonly losModalOpen = signal(false);
  protected readonly editingLos = signal<FiberLink | null>(null);
  protected readonly losSearch = signal('');
  protected readonly losTowerSearch = signal('');
  protected readonly losAntennaSearch = signal('');
  protected readonly losTowerId = signal('');
  protected readonly losAntennaId = signal('');
  protected readonly losColor = signal('#38bdf8');
  protected readonly losColorPresets: { hex: string; name: string }[] = [
    { hex: '#38bdf8', name: 'Azul claro' },
    { hex: '#0ea5e9', name: 'Azul cielo' },
    { hex: '#2563eb', name: 'Azul rey' },
    { hex: '#22d3ee', name: 'Cian' },
    { hex: '#14b8a6', name: 'Turquesa' },
    { hex: '#22c55e', name: 'Verde' },
    { hex: '#84cc16', name: 'Lima' },
    { hex: '#facc15', name: 'Amarillo' },
    { hex: '#f97316', name: 'Naranja' },
    { hex: '#ef4444', name: 'Rojo' },
    { hex: '#ec4899', name: 'Rosa' },
    { hex: '#a855f7', name: 'Violeta' },
  ];

  // Modo de reubicacion manual de nodo (arrastrar con mouse/dedo o tocar nueva posicion)
  protected readonly relocatingNodeId = signal<string | null>(null);
  protected readonly relocateCoords = signal<{ lat: number; lon: number } | null>(null);

  // Pestana activa en el panel inferior (Nodos | Trazados de fibra | Lineas de vista)
  protected readonly activeTableTab = signal<'nodes' | 'links' | 'los'>('nodes');

  protected readonly nodeTypes: { value: UiNodeType; text: string }[] = [
    { value: 'POP', text: 'POP / nodo de distribucion' },
    { value: 'NAP', text: 'Caja NAP' },
    { value: 'MUFLA', text: 'Mufla (empalme de fibra)' },
    { value: 'OLT_SITE', text: 'Sitio de OLT' },
    { value: 'TOWER', text: 'Torre' },
    { value: 'ANTENNA', text: 'Antena' },
  ];

  protected readonly fiberStrandCounts = FIBER_STRAND_COUNTS;

  protected readonly fiberTypes: { value: FiberType; text: string; color: string }[] = [
    { value: 'TRUNK', text: 'Troncal / Backbone', color: '#7c3aed' },
    { value: 'DISTRIBUTION', text: 'Distribucion', color: '#06b6d4' },
    { value: 'DROP', text: 'Derivacion / Acometida', color: '#10b981' },
  ];

  protected readonly fiberColorPresets = ['#7c3aed', '#06b6d4', '#10b981', '#f59e0b', '#ef4444', '#ec4899'];

  protected readonly napCapacities: { value: NapCapacity; text: string }[] = [
    { value: 8, text: '1x8 (8 puertos)' },
    { value: 16, text: '1x16 (16 puertos)' },
  ];

  protected readonly statusOptions: { value: StatusFilter; text: string }[] = [
    { value: 'ALL', text: 'Todos' },
    { value: 'ACTIVE', text: 'Activos' },
    { value: 'INACTIVE', text: 'Inactivos' },
  ];

  protected readonly napFilterOptions: { value: NapFilter; text: string }[] = [
    { value: 'ALL', text: 'Cualquier ocupacion NAP' },
    { value: 'AVAILABLE', text: 'NAP con puertos disponibles' },
    { value: 'LOW', text: 'NAP con pocos puertos' },
    { value: 'FULL', text: 'NAP llena' },
  ];

  protected readonly form = this.fb.nonNullable.group({
    name: ['', Validators.required],
    type: ['NAP' as UiNodeType, Validators.required],
    zoneId: [DEFAULT_COVERAGE_ZONE.id, Validators.required],
    napCapacity: [8 as NapCapacity],
    fusionNotes: [''],
    latitude: [DEFAULT_CENTER[0], [Validators.required, Validators.min(-90), Validators.max(90)]],
    longitude: [DEFAULT_CENTER[1], [Validators.required, Validators.min(-180), Validators.max(180)]],
    status: ['ACTIVE' as NodeStatus, Validators.required],
  });

  protected readonly zoneForm = this.fb.nonNullable.group({
    name: ['', Validators.required],
    department: [''],
    latitude: [DEFAULT_CENTER[0], [Validators.required, Validators.min(-90), Validators.max(90)]],
    longitude: [DEFAULT_CENTER[1], [Validators.required, Validators.min(-180), Validators.max(180)]],
    zoom: [DEFAULT_ZOOM, [Validators.required, Validators.min(10), Validators.max(18)]],
  });

  protected readonly assignForm = this.fb.nonNullable.group({
    clientId: ['', Validators.required],
    portNumber: [''],
  });

  protected readonly linkForm = this.fb.nonNullable.group({
    name: [''],
    fromNodeId: ['', Validators.required],
    toNodeId: ['', Validators.required],
    fiberType: ['DISTRIBUTION' as FiberType, Validators.required],
    strands: [12 as FiberStrandCount, Validators.required],
    color: ['#06b6d4', Validators.required],
  });

  protected readonly losForm = this.fb.nonNullable.group({
    name: [''],
    towerId: ['', Validators.required],
    antennaId: ['', Validators.required],
    color: ['#38bdf8', Validators.required],
    notes: [''],
  });

  protected readonly nodesById = computed(
    () => new Map(this.nodes.value().map((n) => [n.id, n])),
  );

  /** Nodo actualmente en modo de reubicacion manual sobre el mapa. */
  protected readonly relocatingNode = computed<NetworkNode | null>(() => {
    const id = this.relocatingNodeId();
    return id ? (this.nodesById().get(id) ?? null) : null;
  });

  protected readonly hasRelocateChanged = computed(() => {
    const node = this.relocatingNode();
    const coords = this.relocateCoords();
    if (!node || !coords) {
      return false;
    }
    return (
      Math.abs(node.latitude - coords.lat) > 0.0000005 ||
      Math.abs(node.longitude - coords.lon) > 0.0000005
    );
  });

  /** Caja NAP actualmente abierta en el modal de control de puertos. */
  protected readonly managingNap = computed<NetworkNode | null>(() => {
    const id = this.managingNapId();
    if (!id) {
      return null;
    }
    return this.nodes.value().find((n) => n.id === id) ?? null;
  });

  /** Nodo abierto en el modal de vista detallada. */
  protected readonly detailNode = computed<NetworkNode | null>(() => {
    const id = this.detailNodeId();
    return id ? (this.nodesById().get(id) ?? null) : null;
  });

  /** Trazados de fibra conectados al nodo en vista detallada. */
  protected readonly detailNodeLinks = computed<FiberLink[]>(() => {
    const node = this.detailNode();
    if (!node) {
      return [];
    }
    return this.fiberLinks
      .value()
      .filter((l) => l.fromNodeId === node.id || l.toNodeId === node.id);
  });

  /** Trazado de fibra abierto en el modal de vista detallada. */
  protected readonly detailLink = computed<FiberLink | null>(() => {
    const id = this.detailLinkId();
    return id ? (this.fiberLinks.value().find((l) => l.id === id) ?? null) : null;
  });

  protected readonly detailLinkFromNode = computed<NetworkNode | null>(() => {
    const link = this.detailLink();
    return link ? (this.nodesById().get(link.fromNodeId) ?? null) : null;
  });

  protected readonly detailLinkToNode = computed<NetworkNode | null>(() => {
    const link = this.detailLink();
    return link ? (this.nodesById().get(link.toNodeId) ?? null) : null;
  });

  protected readonly detailLinkTubeGroups = computed<FiberTubeGroup[]>(() => {
    const link = this.detailLink();
    return link ? buildFiberTubeGroups(this.linkStrandCount(link.id)) : [];
  });

  /** Hilos actualmente fusionados en los extremos Caja NAP del trazado en vista detallada. */
  protected readonly detailLinkFusedStrands = computed<Map<number, string>>(() => {
    const map = new Map<number, string>();
    const endpoints = [this.detailLinkFromNode(), this.detailLinkToNode()];
    for (const ep of endpoints) {
      if (!ep || ep.type !== 'NAP') {
        continue;
      }
      const meta = this.nodeMetaOf(ep.id);
      if (meta?.strandNumber) {
        map.set(meta.strandNumber, ep.name);
      }
    }
    return map;
  });

  protected readonly clientNapIndex = computed(() => {
    const map = new Map<string, { nodeName: string; portNumber: number }>();
    for (const node of this.nodes.value()) {
      for (const a of node.assignments ?? []) {
        map.set(a.clientId, { nodeName: node.name, portNumber: a.portNumber });
      }
    }
    return map;
  });

  protected readonly napPortSlots = computed<NapPortSlot[]>(() => {
    const nap = this.managingNap();
    if (!nap || nap.type !== 'NAP') {
      return [];
    }
    const capacity = nap.napCapacity ?? 8;
    const byPort = new Map((nap.assignments ?? []).map((a) => [a.portNumber, a]));
    return Array.from({ length: capacity }, (_, i) => ({
      portNumber: i + 1,
      assignment: byPort.get(i + 1) ?? null,
    }));
  });

  protected readonly freePortsForNap = computed(() =>
    this.napPortSlots()
      .filter((s) => !s.assignment)
      .map((s) => s.portNumber),
  );

  protected readonly filteredClients = computed(() => {
    const term = normalize(this.clientSearch());
    const list = this.clients.value();
    if (!term) {
      return list;
    }
    return list.filter((c) =>
      [c.clientCode, c.fullName, c.document, c.address]
        .map((v) => normalize(v))
        .some((v) => v.includes(term)),
    );
  });

  protected readonly zones = computed(() => this.zonesConfig().zones);

  protected readonly defaultZone = computed<CoverageZone>(
    () => this.zones()[0] ?? DEFAULT_COVERAGE_ZONE,
  );

  protected readonly activeZone = computed<CoverageZone | null>(() => {
    const id = this.selectedZoneId();
    if (id === 'ALL') {
      return null;
    }
    return this.zones().find((z) => z.id === id) ?? null;
  });

  protected readonly zoneCounts = computed(() => {
    const cfg = this.zonesConfig();
    const counts = new Map<string, number>();
    for (const node of this.nodes.value()) {
      const zId = resolveNodeZoneId(node.id, cfg);
      counts.set(zId, (counts.get(zId) ?? 0) + 1);
    }
    return counts;
  });

  /** Nodos de la zona/municipio seleccionado (o todos cuando selectedZoneId === 'ALL'). */
  protected readonly zoneNodes = computed(() => {
    const zoneId = this.selectedZoneId();
    const all = this.nodes.value();
    if (zoneId === 'ALL') {
      return all;
    }
    const cfg = this.zonesConfig();
    return all.filter((n) => resolveNodeZoneId(n.id, cfg) === zoneId);
  });

  /** Todos los enlaces (fibra + linea de vista) cuyos nodos pertenecen a la zona/municipio seleccionado. */
  protected readonly zoneAllLinks = computed(() => {
    const links = this.fiberLinks.value();
    if (this.selectedZoneId() === 'ALL') {
      return links;
    }
    const allowed = new Set(this.zoneNodes().map((n) => n.id));
    return links.filter((l) => allowed.has(l.fromNodeId) && allowed.has(l.toNodeId));
  });

  /** Trazados de fibra optica de la zona (excluye lineas de vista inalambricas). */
  protected readonly zoneFiberLinks = computed(() =>
    this.zoneAllLinks().filter((l) => !this.isLineOfSight(l)),
  );

  /** Lineas de vista inalambricas (Torre <-> Antena) de la zona. */
  protected readonly zoneLosLinks = computed(() =>
    this.zoneAllLinks().filter((l) => this.isLineOfSight(l)),
  );

  protected readonly zoneTowers = computed(() =>
    this.zoneNodes().filter((n) => this.nodeKind(n) === 'TOWER'),
  );

  protected readonly zoneAntennas = computed(() =>
    this.zoneNodes().filter((n) => this.nodeKind(n) === 'ANTENNA'),
  );

  protected readonly allTowers = computed(() =>
    this.nodes.value().filter((n) => this.nodeKind(n) === 'TOWER'),
  );

  protected readonly allAntennas = computed(() =>
    this.nodes.value().filter((n) => this.nodeKind(n) === 'ANTENNA'),
  );

  /** IDs de nodos que ya pertenecen a una Linea de vista (excluyendo la que se esta editando). */
  protected readonly connectedLosNodeIds = computed(() => {
    const editingId = this.editingLos()?.id ?? null;
    const used = new Set<string>();
    for (const link of this.fiberLinks.value()) {
      if (!this.isLineOfSight(link)) {
        continue;
      }
      if (editingId && link.id === editingId) {
        continue;
      }
      used.add(link.fromNodeId);
      used.add(link.toNodeId);
    }
    return used;
  });

  /** Antenas disponibles para Linea de vista (sin conexion directa previa). */
  protected readonly availableLosAntennas = computed(() => {
    const base = this.editingLos() ? this.allAntennas() : this.zoneAntennas();
    const used = this.connectedLosNodeIds();
    return base.filter((a) => !used.has(a.id));
  });

  protected readonly filteredLosTowers = computed(() => {
    const base = this.editingLos() ? this.allTowers() : this.zoneTowers();
    const term = normalize(this.losTowerSearch());
    if (!term) {
      return base;
    }
    return base.filter((t) =>
      [t.name, this.nodeZoneName(t.id)].map((v) => normalize(v)).some((v) => v.includes(term)),
    );
  });

  protected readonly filteredLosAntennas = computed(() => {
    const base = this.availableLosAntennas();
    const term = normalize(this.losAntennaSearch());
    if (!term) {
      return base;
    }
    return base.filter((a) =>
      [a.name, this.nodeZoneName(a.id)].map((v) => normalize(v)).some((v) => v.includes(term)),
    );
  });

  protected readonly filteredLinkFromNodes = computed(() => {
    const base = this.editingLink() ? this.nodes.value() : this.zoneNodes();
    const term = normalize(this.linkFromSearch());
    if (!term) {
      return base;
    }
    return base.filter((n) =>
      [n.name, this.uiTypeLabel(this.nodeKind(n)).text, this.nodeZoneName(n.id)]
        .map((v) => normalize(v))
        .some((v) => v.includes(term)),
    );
  });

  protected readonly filteredLinkToNodes = computed(() => {
    const base = this.editingLink() ? this.nodes.value() : this.zoneNodes();
    const term = normalize(this.linkToSearch());
    if (!term) {
      return base;
    }
    return base.filter((n) =>
      [n.name, this.uiTypeLabel(this.nodeKind(n)).text, this.nodeZoneName(n.id)]
        .map((v) => normalize(v))
        .some((v) => v.includes(term)),
    );
  });

  protected readonly losDraftDistanceMeters = computed(() => {
    const tower = this.nodesById().get(this.losTowerId());
    const antenna = this.nodesById().get(this.losAntennaId());
    if (!tower || !antenna) {
      return 0;
    }
    return polylineDistanceMeters([
      [tower.latitude, tower.longitude],
      [antenna.latitude, antenna.longitude],
    ]);
  });

  protected readonly napSummary = computed(() => {
    const naps = this.zoneNodes().filter((n) => n.type === 'NAP');
    const resolved = naps.map((n) => {
      const cap = n.napCapacity ?? 8;
      const used = n.usedPorts ?? n.assignments?.length ?? 0;
      const status: NapOccupancyStatus =
        n.napStatus ?? (used >= cap ? 'FULL' : used / cap >= 0.75 ? 'LOW' : 'AVAILABLE');
      return { cap, used, status };
    });
    const totalPorts = resolved.reduce((s, n) => s + n.cap, 0);
    const usedPorts = resolved.reduce((s, n) => s + n.used, 0);
    return {
      total: naps.length,
      available: resolved.filter((n) => n.status === 'AVAILABLE').length,
      low: resolved.filter((n) => n.status === 'LOW').length,
      full: resolved.filter((n) => n.status === 'FULL').length,
      totalPorts,
      usedPorts,
      freePorts: Math.max(0, totalPorts - usedPorts),
    };
  });

  /** Grupos de tubos y colores TIA/EIA-598-C para la capacidad de fibra seleccionada en la Caja NAP. */
  protected readonly napTubeGroups = computed<FiberTubeGroup[]>(() =>
    buildFiberTubeGroups(this.selectedNapStrandCount()),
  );

  protected readonly activeNapTubeGroup = computed<FiberTubeGroup>(() => {
    const groups = this.napTubeGroups();
    const tube = this.selectedNapTube();
    return groups.find((g) => g.tubeNumber === tube) ?? groups[0];
  });

  protected readonly selectedNapStrandSpec = computed<FiberStrandOption | null>(() =>
    resolveFiberStrand(this.selectedNapStrandCount(), this.selectedNapStrandNumber()),
  );

  /** Trazados de fibra conectados a la Caja NAP que se esta editando (para detectar hilos automaticamente). */
  protected readonly editingNodeConnectedLinks = computed(() => {
    const node = this.editing();
    if (!node) {
      return [];
    }
    return this.fiberLinks
      .value()
      .filter((l) => !this.isLineOfSight(l) && (l.fromNodeId === node.id || l.toNodeId === node.id))
      .map((l) => ({
        link: l,
        strands: this.linkStrandCount(l.id),
        label: l.name || `${this.nodeName(l.fromNodeId)} → ${this.nodeName(l.toNodeId)}`,
      }));
  });

  protected readonly byType = computed(() => {
    const all = this.zoneNodes();
    return this.nodeTypes.map((t) => ({
      ...t,
      icon: NODE_ICONS[t.value],
      image: NODE_IMAGES[t.value] ?? null,
      color: NODE_COLORS[t.value],
      label: this.uiTypeLabel(t.value),
      count: all.filter((n) => this.nodeKind(n) === t.value).length,
      active: all.filter((n) => this.nodeKind(n) === t.value && n.status === 'ACTIVE').length,
    }));
  });

  protected readonly filtered = computed(() => {
    const term = normalize(this.search());
    const type = this.typeFilter();
    const status = this.statusFilter();
    const nap = this.napFilter();
    return this.zoneNodes().filter((node) => {
      const kind = this.nodeKind(node);
      if (type !== 'ALL' && kind !== type) {
        return false;
      }
      if (status !== 'ALL' && node.status !== status) {
        return false;
      }
      if (nap !== 'ALL' && (node.type !== 'NAP' || node.napStatus !== nap)) {
        return false;
      }
      if (!term) {
        return true;
      }
      const capText = node.napCapacity ? `1x${node.napCapacity}` : '';
      const zoneName = this.nodeZoneName(node.id);
      const meta = this.nodeMetaOf(node.id);
      const strand = this.nodeStrandSpec(node);
      return [
        node.name,
        this.uiTypeLabel(kind).text,
        capText,
        zoneName,
        meta?.fusionNotes ?? '',
        strand?.label ?? '',
        `${node.latitude}`,
        `${node.longitude}`,
      ]
        .map((v) => normalize(v))
        .some((v) => v.includes(term));
    });
  });

  protected readonly pager = paginate(this.filtered, 10);

  protected readonly filteredLinks = computed(() => {
    const term = normalize(this.linkSearch());
    const type = this.linkTypeFilter();
    const map = this.nodesById();
    return this.zoneFiberLinks().filter((link) => {
      if (type !== 'ALL' && link.fiberType !== type) {
        return false;
      }
      if (!term) {
        return true;
      }
      const fromName = map.get(link.fromNodeId)?.name ?? '';
      const toName = map.get(link.toNodeId)?.name ?? '';
      const strands = `${this.linkStrandCount(link.id)} hilos`;
      return [link.name, fromName, toName, FIBER_META[link.fiberType].text, strands]
        .map((v) => normalize(v))
        .some((v) => v.includes(term));
    });
  });

  protected readonly linksPager = paginate(this.filteredLinks, 10);

  protected readonly filteredLosLinks = computed(() => {
    const term = normalize(this.losSearch());
    const map = this.nodesById();
    return this.zoneLosLinks().filter((link) => {
      if (!term) {
        return true;
      }
      const fromName = map.get(link.fromNodeId)?.name ?? '';
      const toName = map.get(link.toNodeId)?.name ?? '';
      const notes = this.linkMetaOf(link.id)?.notes ?? '';
      return [link.name, fromName, toName, notes, 'linea de vista']
        .map((v) => normalize(v))
        .some((v) => v.includes(term));
    });
  });

  protected readonly losPager = paginate(this.filteredLosLinks, 10);

  protected readonly totalFiberMeters = computed(() =>
    this.zoneFiberLinks().reduce((sum, link) => sum + this.linkDistanceMeters(link), 0),
  );

  protected readonly draftDistanceMeters = computed(() => {
    const coords = this.draftPolylineCoords();
    return polylineDistanceMeters(coords);
  });

  /** Fallback relativo si el CDN de Leaflet no esta disponible. */
  protected readonly plotted = computed(() => {
    const all = this.filtered();
    if (all.length === 0) {
      return [];
    }
    const lats = all.map((n) => n.latitude);
    const lons = all.map((n) => n.longitude);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const spanLat = maxLat - minLat || 1;
    const spanLon = maxLon - minLon || 1;

    return all.map((node) => {
      const kind = this.nodeKind(node);
      return {
        node,
        icon: NODE_ICONS[kind],
        image: NODE_IMAGES[kind] ?? null,
        label: this.uiTypeLabel(kind),
        top: 8 + ((maxLat - node.latitude) / spanLat) * 84,
        left: 8 + ((node.longitude - minLon) / spanLon) * 84,
      };
    });
  });

  constructor() {
    effect(() => {
      const tenant = this.tenantService.tenant();
      const slug = tenant?.slug ?? this.auth.tenantSlug();
      const loaded = loadCoverageZones(slug, tenant);
      this.zonesConfig.set(loaded);
      const sel = this.selectedZoneId();
      if (sel !== 'ALL' && !loaded.zones.some((z) => z.id === sel)) {
        this.selectedZoneId.set('ALL');
      }
    });

    effect(() => {
      const host = this.mapHost()?.nativeElement;
      const list = this.filtered();
      const links = this.zoneAllLinks();
      const mapById = this.nodesById();
      const activeEditLinkId = this.tracingFiber() ? this.editingLink()?.id ?? null : null;
      const relocId = this.relocatingNodeId();
      const relocCoords = this.relocateCoords();
      if (!host) {
        return;
      }
      this.ensureMap(host);
      const override = relocId && relocCoords ? { nodeId: relocId, ...relocCoords } : null;
      this.renderFiberLinks(links, mapById, activeEditLinkId, override);
      this.renderMarkers(list, override);
    });

    effect(() => {
      const tracing = this.tracingFiber();
      const waypoints = this.draftWaypoints();
      const fromId = this.draftFromNodeId();
      const toId = this.draftToNodeId();
      const color = this.draftFiberColor();
      this.renderDraftFiber(tracing, fromId, toId, waypoints, color);
    });

    const qpSub = this.route.queryParamMap.subscribe((params) => {
      const full = params.get('vista') === 'mapa';
      const changed = this.mapFullPage() !== full;
      this.mapFullPage.set(full);
      if (full && this.mapCollapsed()) {
        this.mapCollapsed.set(false);
      }
      if (changed) {
        this.refreshMapSize();
      }
    });

    effect(() => {
      document.body.classList.toggle('map-fullpage-open', this.mapFullPage());
    });

    // Sincronizacion automatica con el backend para mantener Cajas NAP y Por tipo de nodo al dia
    const syncTimer = setInterval(() => {
      if (
        document.visibilityState === 'visible' &&
        !this.saving() &&
        !this.tracingFiber() &&
        !this.relocatingNodeId()
      ) {
        this.nodes.reload();
        this.fiberLinks.reload();
      }
    }, 30000);

    const onWindowFocus = () => {
      if (!this.saving() && !this.tracingFiber() && !this.relocatingNodeId()) {
        this.nodes.reload();
      }
    };
    window.addEventListener('focus', onWindowFocus);

    this.destroyRef.onDestroy(() => {
      clearInterval(syncTimer);
      window.removeEventListener('focus', onWindowFocus);
      qpSub.unsubscribe();
      document.body.classList.remove('map-fullpage-open');
      this.map?.remove();
      this.map = null;
      this.markersLayer = null;
      this.fiberLayer = null;
      this.draftFiberLayer = null;
      this.activeTileLayers = [];
    });
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    if (
      this.mapFullPage() &&
      !this.modalOpen() &&
      !this.linkModalOpen() &&
      !this.losModalOpen() &&
      !this.zoneModalOpen() &&
      !this.deleting() &&
      !this.deletingLink() &&
      !this.managingNapId() &&
      !this.detailNodeId() &&
      !this.detailLinkId()
    ) {
      this.closeFullPageMap();
    }
  }

  protected zoneLabel(zone: CoverageZone): string {
    return zoneDisplayName(zone);
  }

  protected zoneNodeCount(zoneId: string): number {
    return this.zoneCounts().get(zoneId) ?? 0;
  }

  protected nodeZoneId(nodeId: string): string {
    return resolveNodeZoneId(nodeId, this.zonesConfig());
  }

  protected nodeZoneName(nodeId: string): string {
    const zId = this.nodeZoneId(nodeId);
    const zone = this.zones().find((z) => z.id === zId);
    return zone ? zoneDisplayName(zone) : zoneDisplayName(DEFAULT_COVERAGE_ZONE);
  }

  protected selectZone(zoneId: string): void {
    if (this.selectedZoneId() === zoneId) {
      return;
    }
    this.selectedZoneId.set(zoneId);
    this.pickedCoords.set(null);
    this.allowAutoFitOnce = true;

    const targetZone = zoneId === 'ALL' ? null : (this.zones().find((z) => z.id === zoneId) ?? null);
    const matchingNodes = this.zoneNodes();
    if (this.map && targetZone && matchingNodes.length === 0) {
      this.allowAutoFitOnce = false;
      this.hasInitialFit = true;
      this.map.setView([targetZone.latitude, targetZone.longitude], targetZone.zoom);
    }
  }

  protected openCreateZone(): void {
    const center = this.map?.getCenter?.();
    const zoom = this.map?.getZoom?.();
    this.editingZone.set(null);
    this.zoneForm.reset({
      name: '',
      department: 'Narino',
      latitude: center ? Number(center.lat.toFixed(6)) : DEFAULT_CENTER[0],
      longitude: center ? Number(center.lng.toFixed(6)) : DEFAULT_CENTER[1],
      zoom: zoom ? Math.min(18, Math.max(10, Math.round(zoom))) : DEFAULT_ZOOM,
    });
    this.zoneModalOpen.set(true);
  }

  protected openEditZone(zone: CoverageZone): void {
    this.editingZone.set(zone);
    this.zoneForm.reset({
      name: zone.name,
      department: zone.department,
      latitude: zone.latitude,
      longitude: zone.longitude,
      zoom: zone.zoom,
    });
    this.zoneModalOpen.set(true);
  }

  protected useCurrentMapCenterForZone(): void {
    const center = this.map?.getCenter?.();
    const zoom = this.map?.getZoom?.();
    if (!center) {
      this.toast.info('Mueve el mapa a la ubicacion deseada e intenta de nuevo.');
      return;
    }
    this.zoneForm.patchValue({
      latitude: Number(center.lat.toFixed(6)),
      longitude: Number(center.lng.toFixed(6)),
      ...(zoom ? { zoom: Math.min(18, Math.max(10, Math.round(zoom))) } : {}),
    });
    this.toast.success('Coordenadas capturadas desde el centro actual del mapa.');
  }

  protected async lookupZoneCoordinates(): Promise<void> {
    const raw = this.zoneForm.getRawValue();
    const name = raw.name.trim();
    if (!name || this.searchingZoneCoords()) {
      this.toast.error('Escribe primero el nombre del municipio o zona.');
      return;
    }
    const query = [name, raw.department.trim(), 'Colombia'].filter(Boolean).join(', ');
    this.searchingZoneCoords.set(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`,
      );
      if (!res.ok) {
        throw new Error('No fue posible consultar el servicio de ubicacion.');
      }
      const data = (await res.json()) as { lat: string; lon: string; display_name?: string }[];
      if (!data.length) {
        this.toast.error(`No se encontraron coordenadas para "${query}". Puedes indicarlas manualmente.`);
        return;
      }
      const lat = Number(Number(data[0].lat).toFixed(6));
      const lon = Number(Number(data[0].lon).toFixed(6));
      this.zoneForm.patchValue({ latitude: lat, longitude: lon, zoom: 14 });
      this.toast.success(`Ubicacion encontrada: ${lat}, ${lon}`);
    } catch {
      this.toast.error('No se pudieron buscar coordenadas automaticamente. Ingresalas manualmente o usa el centro del mapa.');
    } finally {
      this.searchingZoneCoords.set(false);
    }
  }

  protected saveZone(): void {
    if (this.zoneForm.invalid || this.savingZone()) {
      this.zoneForm.markAllAsTouched();
      return;
    }
    const raw = this.zoneForm.getRawValue();
    const current = this.editingZone();
    const prev = this.zonesConfig();
    const existingIds = new Set(prev.zones.map((z) => z.id));

    const zone: CoverageZone = {
      id: current ? current.id : slugifyZoneId(raw.name, existingIds),
      name: raw.name.trim(),
      department: raw.department.trim(),
      latitude: Number(Number(raw.latitude).toFixed(6)),
      longitude: Number(Number(raw.longitude).toFixed(6)),
      zoom: Math.min(18, Math.max(10, Math.round(Number(raw.zoom) || DEFAULT_ZOOM))),
    };

    const nextZones = current
      ? prev.zones.map((z) => (z.id === current.id ? zone : z))
      : [...prev.zones, zone];

    const nextConfig: CoverageZonesConfig = {
      ...prev,
      zones: nextZones,
      nodeZones: { ...prev.nodeZones },
    };

    this.persistZonesConfig(nextConfig, current ? `Zona "${zoneDisplayName(zone)}" actualizada.` : `Zona "${zoneDisplayName(zone)}" creada.`);
    this.zoneModalOpen.set(false);
    this.editingZone.set(null);

    if (!current) {
      this.selectedZoneId.set(zone.id);
      this.hasInitialFit = true;
      this.allowAutoFitOnce = false;
      this.map?.setView([zone.latitude, zone.longitude], zone.zoom);
    }
  }

  protected deleteZone(zone: CoverageZone): void {
    const prev = this.zonesConfig();
    if (prev.zones.length <= 1) {
      this.toast.error('Debe existir al menos una zona de cobertura.');
      return;
    }
    const remaining = prev.zones.filter((z) => z.id !== zone.id);
    const fallbackId = remaining[0].id;
    const nextNodeZones: Record<string, string> = {};
    for (const [nId, zId] of Object.entries(prev.nodeZones)) {
      nextNodeZones[nId] = zId === zone.id ? fallbackId : zId;
    }
    const nextConfig: CoverageZonesConfig = {
      ...prev,
      zones: remaining,
      nodeZones: nextNodeZones,
    };
    this.persistZonesConfig(nextConfig, `Zona "${zoneDisplayName(zone)}" eliminada.`);
    if (this.selectedZoneId() === zone.id) {
      this.selectZone('ALL');
    }
    this.zoneModalOpen.set(false);
    this.editingZone.set(null);
  }

  private persistZonesConfig(config: CoverageZonesConfig, successMessage?: string): void {
    const tenant = this.tenantService.tenant();
    const slug = tenant?.slug ?? this.auth.tenantSlug();
    const clean = cacheCoverageZones(slug, config);
    this.zonesConfig.set(clean);

    const role = this.auth.role();
    const canSyncBackend = role === 'SUPER_ADMIN' || role === 'ADMIN_ISP';
    const targetMod = canSyncBackend ? pickNetworkConfigModule(tenant) : null;

    if (tenant && targetMod) {
      this.savingZone.set(true);
      const nextModConfig = { ...(targetMod.config ?? {}), coverageConfig: clean };
      this.authApi
        .updateModule(tenant.id, targetMod.moduleKey, {
          enabled: targetMod.enabled,
          config: nextModConfig,
        })
        .subscribe({
          next: (updated) => {
            this.savingZone.set(false);
            this.tenantService.replaceTenant(updated);
            if (successMessage) {
              this.toast.success(successMessage);
            }
          },
          error: () => {
            this.savingZone.set(false);
            if (successMessage) {
              this.toast.success(successMessage);
            }
          },
        });
    } else if (successMessage) {
      this.toast.success(successMessage);
    }
  }

  protected nodeKind(node: NetworkNode): UiNodeType {
    const kind = this.zonesConfig().nodeMeta[node.id]?.kind;
    if (kind === 'MUFLA' || kind === 'ANTENNA') {
      return kind;
    }
    return node.type;
  }

  protected nodeImage(kind: UiNodeType): string | null {
    return NODE_IMAGES[kind] ?? null;
  }

  protected uiTypeLabel(kind: UiNodeType): { text: string; badge: string } {
    if (kind === 'MUFLA') {
      return { text: 'Mufla', badge: 'badge-warning' };
    }
    if (kind === 'ANTENNA') {
      return { text: 'Antena', badge: 'badge-info' };
    }
    return nodeTypeLabel(kind);
  }

  protected nodeMetaOf(nodeId: string): CoverageNodeMeta | null {
    return this.zonesConfig().nodeMeta[nodeId] ?? null;
  }

  protected linkMetaOf(linkId: string): CoverageLinkMeta | null {
    return this.zonesConfig().linkMeta[linkId] ?? null;
  }

  protected isLineOfSight(link: FiberLink | null | undefined): boolean {
    if (!link) {
      return false;
    }
    return this.zonesConfig().linkMeta[link.id]?.kind === 'LINE_OF_SIGHT';
  }

  protected linkStrandCount(linkId: string): FiberStrandCount {
    return this.zonesConfig().linkMeta[linkId]?.strands ?? 12;
  }

  protected nodeStrandSpec(node: NetworkNode): FiberStrandOption | null {
    if (node.type !== 'NAP') {
      return null;
    }
    const meta = this.nodeMetaOf(node.id);
    if (!meta?.strandNumber) {
      return null;
    }
    const count = meta.strandCount ?? this.connectedStrandCountForNode(node.id) ?? 12;
    return resolveFiberStrand(count, meta.strandNumber);
  }

  protected connectedStrandCountForNode(nodeId: string): FiberStrandCount | null {
    const link = this.fiberLinks
      .value()
      .find((l) => !this.isLineOfSight(l) && (l.fromNodeId === nodeId || l.toNodeId === nodeId));
    return link ? this.linkStrandCount(link.id) : null;
  }

  private computeNextNapName(zoneId: string): string {
    const cfg = this.zonesConfig();
    const napsInZone = this.nodes
      .value()
      .filter((n) => n.type === 'NAP' && resolveNodeZoneId(n.id, cfg) === zoneId);
    return computeNextNapBoxName(napsInZone);
  }

  private computeNextMuflaName(zoneId: string): string {
    const cfg = this.zonesConfig();
    const muflasInZone = this.nodes
      .value()
      .filter((n) => this.nodeKind(n) === 'MUFLA' && resolveNodeZoneId(n.id, cfg) === zoneId);
    return computeNextMuflaName(muflasInZone);
  }

  protected nodeName(nodeId: string): string {
    return this.nodesById().get(nodeId)?.name ?? 'Nodo eliminado';
  }

  protected fiberMeta(type: FiberType): { text: string; badge: string; color: string } {
    return FIBER_META[type];
  }

  protected linkCoords(link: FiberLink): [number, number][] {
    const from = this.nodesById().get(link.fromNodeId);
    const to = this.nodesById().get(link.toNodeId);
    if (!from || !to) {
      return [];
    }
    return [
      [from.latitude, from.longitude],
      ...(link.waypoints ?? []).map((p) => [p.lat, p.lon] as [number, number]),
      [to.latitude, to.longitude],
    ];
  }

  protected linkDistanceMeters(link: FiberLink): number {
    return polylineDistanceMeters(this.linkCoords(link));
  }

  protected formatDistance(meters: number): string {
    if (meters >= 1000) {
      return `${(meters / 1000).toFixed(2)} km`;
    }
    return `${Math.round(meters)} m`;
  }

  protected napOccupancyMeta(node: NetworkNode): { text: string; badge: string; color: string; pct: number } {
    const cap = node.napCapacity ?? 8;
    const used = node.usedPorts ?? 0;
    const free = node.availablePorts ?? Math.max(0, cap - used);
    const pct = Math.min(100, Math.round((used / cap) * 100));
    switch (node.napStatus) {
      case 'FULL':
        return { text: 'Llena (0 libres)', badge: 'badge-danger', color: '#ef4444', pct };
      case 'LOW':
        return { text: `Pocos puertos (${free} libre${free === 1 ? '' : 's'})`, badge: 'badge-warning', color: '#f59e0b', pct };
      default:
        return { text: `Disponible (${free} libres)`, badge: 'badge-success', color: '#10b981', pct };
    }
  }

  protected clientLabel(clientId: string): { name: string; sub: string } {
    const client = this.clients.value().find((c) => c.id === clientId);
    if (!client) {
      return { name: 'Cliente', sub: clientId.slice(0, 8) };
    }
    return {
      name: client.fullName,
      sub: `${client.clientCode ? '#' + client.clientCode + ' · ' : ''}${client.document}`,
    };
  }

  protected clientOptionText(client: Client): string {
    const prefix = client.clientCode ? `[${client.clientCode}] ` : '';
    const existing = this.clientNapIndex().get(client.id);
    const suffix = existing ? ` — ya en ${existing.nodeName} (P${existing.portNumber})` : '';
    return `${prefix}${client.fullName} · ${client.document}${suffix}`;
  }

  protected isClientAssignedElsewhere(clientId: string): boolean {
    return this.clientNapIndex().has(clientId);
  }

  protected openFullPageMap(): void {
    if (this.mapCollapsed()) {
      this.mapCollapsed.set(false);
    }
    this.mapFullPage.set(true);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { vista: 'mapa' },
      queryParamsHandling: 'merge',
    });
    this.refreshMapSize();
  }

  protected closeFullPageMap(): void {
    this.mapFullPage.set(false);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { vista: null },
      queryParamsHandling: 'merge',
    });
    this.refreshMapSize();
  }

  protected toggleMapCollapsed(): void {
    const next = !this.mapCollapsed();
    this.mapCollapsed.set(next);
    if (!next) {
      this.refreshMapSize();
    }
  }

  private ensureMapExpanded(): boolean {
    if (!this.mapCollapsed()) {
      return false;
    }
    this.mapCollapsed.set(false);
    this.refreshMapSize();
    return true;
  }

  private refreshMapSize(): void {
    requestAnimationFrame(() => {
      this.map?.invalidateSize();
      setTimeout(() => this.map?.invalidateSize(), 180);
    });
  }

  protected focusNode(node: NetworkNode): void {
    const wasCollapsed = this.ensureMapExpanded();
    const run = () => {
      if (this.map) {
        this.map.invalidateSize();
        this.map.setView([node.latitude, node.longitude], 17);
      }
      this.mapHost()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    if (wasCollapsed) {
      setTimeout(run, 60);
    } else {
      run();
    }
  }

  protected focusLink(link: FiberLink): void {
    const coords = this.linkCoords(link);
    if (!this.map || coords.length === 0) {
      return;
    }
    const wasCollapsed = this.ensureMapExpanded();
    const run = () => {
      this.map?.invalidateSize();
      this.map?.fitBounds(coords, { padding: [50, 50], maxZoom: 17 });
      this.mapHost()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    if (wasCollapsed) {
      setTimeout(run, 60);
    } else {
      run();
    }
  }

  protected recenterMap(): void {
    this.ensureMapExpanded();
    if (!this.map) {
      return;
    }
    const list = this.filtered();
    if (list.length === 0) {
      const zone = this.activeZone() ?? this.defaultZone();
      this.map.setView([zone.latitude, zone.longitude], zone.zoom);
      return;
    }
    if (list.length === 1) {
      this.map.setView([list[0].latitude, list[0].longitude], 16);
      return;
    }
    this.map.fitBounds(
      list.map((n) => [n.latitude, n.longitude] as [number, number]),
      { padding: [40, 40], maxZoom: 17 },
    );
  }

  // ---------- Nodos y NAP ----------

  protected openCreate(lat?: number, lon?: number): void {
    if (!this.canCreateNode()) {
      return;
    }
    const picked = this.pickedCoords();
    const targetZone = this.activeZone() ?? this.defaultZone();
    const autoName = this.computeNextNapName(targetZone.id);
    const zoneLinks = this.zoneFiberLinks();
    const defaultStrands = zoneLinks.length > 0 ? this.linkStrandCount(zoneLinks[0].id) : 12;
    this.lastAutoNodeName = autoName;
    this.editing.set(null);
    this.selectedNodeType.set('NAP');
    this.selectedNapCapacity.set(8);
    this.selectedNapStrandCount.set(defaultStrands);
    this.selectedNapTube.set(1);
    this.selectedNapStrandNumber.set(null);
    this.form.reset({
      name: autoName,
      type: 'NAP',
      zoneId: targetZone.id,
      napCapacity: 8,
      fusionNotes: '',
      latitude: lat ?? picked?.lat ?? targetZone.latitude,
      longitude: lon ?? picked?.lon ?? targetZone.longitude,
      status: 'ACTIVE',
    });
    this.modalOpen.set(true);
  }

  protected openEdit(node: NetworkNode): void {
    if (!this.canEditNode()) {
      return;
    }
    const kind = this.nodeKind(node);
    const meta = this.nodeMetaOf(node.id);
    const cap = (node.napCapacity ?? 8) as NapCapacity;
    const connectedStrands = this.connectedStrandCountForNode(node.id);
    const strandCount = meta?.strandCount ?? connectedStrands ?? 12;
    const strandNum = meta?.strandNumber ?? null;
    const resolvedStrand = resolveFiberStrand(strandCount, strandNum);

    this.lastAutoNodeName = '';
    this.editing.set(node);
    this.selectedNodeType.set(kind);
    this.selectedNapCapacity.set(cap);
    this.selectedNapStrandCount.set(strandCount);
    this.selectedNapTube.set(resolvedStrand?.tubeNumber ?? 1);
    this.selectedNapStrandNumber.set(resolvedStrand?.strandNumber ?? null);
    this.form.reset({
      name: node.name,
      type: kind,
      zoneId: this.nodeZoneId(node.id),
      napCapacity: cap,
      fusionNotes: meta?.fusionNotes ?? '',
      latitude: node.latitude,
      longitude: node.longitude,
      status: node.status,
    });
    this.modalOpen.set(true);
  }

  protected onNodeTypeChange(type: UiNodeType): void {
    this.selectedNodeType.set(type);
    this.form.controls.type.setValue(type);
    if (!this.editing()) {
      const currentName = this.form.controls.name.value.trim();
      const zoneId = this.form.controls.zoneId.value || this.defaultZone().id;
      if (type === 'NAP') {
        if (!currentName || currentName === this.lastAutoNodeName) {
          const nextName = this.computeNextNapName(zoneId);
          this.lastAutoNodeName = nextName;
          this.form.controls.name.setValue(nextName);
        }
      } else if (type === 'MUFLA') {
        if (!currentName || currentName === this.lastAutoNodeName) {
          const nextName = this.computeNextMuflaName(zoneId);
          this.lastAutoNodeName = nextName;
          this.form.controls.name.setValue(nextName);
        }
      } else if (currentName === this.lastAutoNodeName) {
        this.lastAutoNodeName = '';
        this.form.controls.name.setValue('');
      }
    }
  }

  protected onNodeZoneChange(zoneId: string): void {
    this.form.controls.zoneId.setValue(zoneId);
    if (!this.editing()) {
      const zone = this.zones().find((z) => z.id === zoneId);
      if (zone && !this.pickedCoords()) {
        this.form.patchValue({ latitude: zone.latitude, longitude: zone.longitude });
      }
      const currentName = this.form.controls.name.value.trim();
      if (!currentName || currentName === this.lastAutoNodeName) {
        if (this.selectedNodeType() === 'NAP') {
          const nextName = this.computeNextNapName(zoneId);
          this.lastAutoNodeName = nextName;
          this.form.controls.name.setValue(nextName);
        } else if (this.selectedNodeType() === 'MUFLA') {
          const nextName = this.computeNextMuflaName(zoneId);
          this.lastAutoNodeName = nextName;
          this.form.controls.name.setValue(nextName);
        }
      }
    }
  }

  protected setNapStrandCount(count: FiberStrandCount): void {
    this.selectedNapStrandCount.set(count);
    const groups = buildFiberTubeGroups(count);
    if (this.selectedNapTube() > groups.length) {
      this.selectedNapTube.set(1);
    }
    const currentStrand = this.selectedNapStrandNumber();
    if (currentStrand && currentStrand > count) {
      this.selectedNapStrandNumber.set(null);
    }
  }

  protected setNapTube(tubeNumber: number): void {
    this.selectedNapTube.set(tubeNumber);
  }

  protected selectNapStrand(strandNumber: number | null): void {
    this.selectedNapStrandNumber.set(
      this.selectedNapStrandNumber() === strandNumber ? null : strandNumber,
    );
  }

  protected setLinkStrands(strands: FiberStrandCount): void {
    this.selectedLinkStrands.set(strands);
    this.linkForm.controls.strands.setValue(strands);
  }

  protected setNapCapacity(cap: NapCapacity): void {
    this.selectedNapCapacity.set(cap);
    this.form.controls.napCapacity.setValue(cap);
  }

  protected openNapPorts(node: NetworkNode): void {
    if (!this.canNapPorts()) {
      return;
    }
    this.managingNapId.set(node.id);
    this.clientSearch.set('');
    this.selectedPort.set('');
    const firstFreeClient = this.clients.value().find((c) => !this.clientNapIndex().has(c.id));
    this.assignForm.reset({
      clientId: firstFreeClient?.id ?? this.clients.value()[0]?.id ?? '',
      portNumber: '',
    });
  }

  protected pickPort(portNumber: number): void {
    const val = String(portNumber);
    this.selectedPort.set(val);
    this.assignForm.controls.portNumber.setValue(val);
  }

  protected onPortSelectChange(value: string): void {
    this.selectedPort.set(value);
  }

  protected confirmDelete(node: NetworkNode): void {
    this.deleting.set(node);
  }

  // ---------- Reubicacion manual de nodos en el mapa ----------

  protected startRelocateNode(node: NetworkNode): void {
    if (!this.canMoveNode()) {
      return;
    }
    const wasCollapsed = this.ensureMapExpanded();
    // Cancela trazado de fibra si estaba activo para evitar conflictos de clics en el mapa
    this.tracingFiber.set(false);
    this.editingLink.set(null);
    this.draftWaypoints.set([]);
    this.pickedCoords.set(null);

    this.relocatingNodeId.set(node.id);
    this.relocateCoords.set({ lat: node.latitude, lon: node.longitude });

    const focus = () => {
      if (this.map) {
        this.map.invalidateSize();
        this.map.setView([node.latitude, node.longitude], 17);
      }
      this.mapHost()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    if (wasCollapsed) {
      setTimeout(focus, 60);
    } else {
      focus();
    }
  }

  protected resetRelocateNode(): void {
    const node = this.relocatingNode();
    if (!node) {
      return;
    }
    this.relocateCoords.set({ lat: node.latitude, lon: node.longitude });
  }

  protected cancelRelocateNode(): void {
    this.relocatingNodeId.set(null);
    this.relocateCoords.set(null);
  }

  protected saveRelocateNode(): void {
    const node = this.relocatingNode();
    const coords = this.relocateCoords();
    if (!node || !coords || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.api
      .updateNode(node.id, {
        name: node.name,
        type: node.type,
        latitude: coords.lat,
        longitude: coords.lon,
        status: node.status,
        napCapacity: node.type === 'NAP' ? ((node.napCapacity ?? 8) as NapCapacity) : null,
      })
      .subscribe({
        next: (updated) => {
          this.saving.set(false);
          this.nodes.update((list) => list.map((n) => (n.id === updated.id ? updated : n)));
          this.relocatingNodeId.set(null);
          this.relocateCoords.set(null);
          this.toast.success(`Ubicacion de "${updated.name}" actualizada en el mapa.`);
        },
        error: (err: unknown) => {
          this.saving.set(false);
          this.toast.error(describeHttpError(err));
        },
      });
  }

  // ---------- Trazados de fibra optica ----------

  protected openCreateLink(keepDraft = false): void {
    if (!this.canFiberLinks()) {
      return;
    }
    const all = this.zoneNodes();
    if (all.length < 2) {
      this.toast.error('Registra al menos 2 nodos en esta zona para trazar una conexion de fibra optica.');
      return;
    }
    this.editingLink.set(null);
    this.linkFromSearch.set('');
    this.linkToSearch.set('');
    if (!keepDraft) {
      const fromId = all[0].id;
      const toId = all[1].id;
      this.draftFromNodeId.set(fromId);
      this.draftToNodeId.set(toId);
      this.draftFiberColor.set(FIBER_META.DISTRIBUTION.color);
      this.draftWaypoints.set([]);
      this.selectedLinkStrands.set(12);
      this.linkForm.reset({
        name: '',
        fromNodeId: fromId,
        toNodeId: toId,
        fiberType: 'DISTRIBUTION',
        strands: 12,
        color: FIBER_META.DISTRIBUTION.color,
      });
    }
    this.tracingFiber.set(false);
    this.linkModalOpen.set(true);
  }

  protected openEditLink(link: FiberLink): void {
    const strands = this.linkStrandCount(link.id);
    this.editingLink.set(link);
    this.linkFromSearch.set('');
    this.linkToSearch.set('');
    this.draftFromNodeId.set(link.fromNodeId);
    this.draftToNodeId.set(link.toNodeId);
    this.draftFiberColor.set(link.color);
    this.draftWaypoints.set([...(link.waypoints ?? [])]);
    this.selectedLinkStrands.set(strands);
    this.linkForm.reset({
      name: link.name ?? '',
      fromNodeId: link.fromNodeId,
      toNodeId: link.toNodeId,
      fiberType: link.fiberType,
      strands,
      color: link.color,
    });
    this.tracingFiber.set(false);
    this.linkModalOpen.set(true);
  }

  /**
   * Entra directamente al modo interactivo de ajuste de trayectoria sobre el mapa
   * para un trazado de fibra ya existente (arrastrar vertices, agregar curvas en '+' y guardar).
   */
  protected startAdjustExistingLink(link: FiberLink): void {
    const wasCollapsed = this.ensureMapExpanded();
    this.cancelRelocateNode();
    const strands = this.linkStrandCount(link.id);
    this.editingLink.set(link);
    this.draftFromNodeId.set(link.fromNodeId);
    this.draftToNodeId.set(link.toNodeId);
    this.draftFiberColor.set(link.color);
    this.draftWaypoints.set([...(link.waypoints ?? [])]);
    this.selectedLinkStrands.set(strands);
    this.linkForm.reset({
      name: link.name ?? '',
      fromNodeId: link.fromNodeId,
      toNodeId: link.toNodeId,
      fiberType: link.fiberType,
      strands,
      color: link.color,
    });
    this.linkModalOpen.set(false);
    this.tracingFiber.set(true);

    const coords = this.linkCoords(link);
    const focus = () => {
      if (this.map && coords.length >= 2) {
        this.map.invalidateSize();
        this.map.fitBounds(coords, { padding: [55, 55], maxZoom: 18 });
      }
      this.mapHost()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    if (wasCollapsed) {
      setTimeout(focus, 60);
    } else {
      focus();
    }
  }

  protected startTraceOnMap(): void {
    const wasCollapsed = this.ensureMapExpanded();
    this.cancelRelocateNode();
    const raw = this.linkForm.getRawValue();
    if (!raw.fromNodeId || !raw.toNodeId || raw.fromNodeId === raw.toNodeId) {
      this.toast.error('Selecciona un nodo de origen y un nodo de destino diferentes antes de trazar.');
      return;
    }
    this.draftFromNodeId.set(raw.fromNodeId);
    this.draftToNodeId.set(raw.toNodeId);
    this.draftFiberColor.set(raw.color);
    this.linkModalOpen.set(false);
    this.tracingFiber.set(true);

    const coords = this.draftPolylineCoords();
    const focus = () => {
      if (this.map && coords.length >= 2) {
        this.map.invalidateSize();
        this.map.fitBounds(coords, { padding: [55, 55], maxZoom: 18 });
      }
      this.mapHost()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    if (wasCollapsed) {
      setTimeout(focus, 60);
    } else {
      focus();
    }
  }

  protected undoDraftWaypoint(): void {
    this.draftWaypoints.update((pts) => pts.slice(0, -1));
  }

  protected clearDraftWaypoints(): void {
    this.draftWaypoints.set([]);
  }

  protected finishTraceAndSave(): void {
    if (this.editingLink()) {
      this.saveLink();
      return;
    }
    this.tracingFiber.set(false);
    this.linkModalOpen.set(true);
  }

  protected cancelTrace(): void {
    this.tracingFiber.set(false);
    this.editingLink.set(null);
    this.draftWaypoints.set([]);
  }

  protected onLinkFromChange(nodeId: string): void {
    this.draftFromNodeId.set(nodeId);
  }

  protected onLinkToChange(nodeId: string): void {
    this.draftToNodeId.set(nodeId);
  }

  protected onLinkFromSearchChange(value: string): void {
    this.linkFromSearch.set(value);
    const matches = this.filteredLinkFromNodes();
    const current = this.linkForm.controls.fromNodeId.value;
    if (!matches.some((n) => n.id === current)) {
      const nextId = matches[0]?.id ?? '';
      this.linkForm.controls.fromNodeId.setValue(nextId);
      this.draftFromNodeId.set(nextId);
    }
  }

  protected onLinkToSearchChange(value: string): void {
    this.linkToSearch.set(value);
    const matches = this.filteredLinkToNodes();
    const current = this.linkForm.controls.toNodeId.value;
    if (!matches.some((n) => n.id === current)) {
      const nextId = matches[0]?.id ?? '';
      this.linkForm.controls.toNodeId.setValue(nextId);
      this.draftToNodeId.set(nextId);
    }
  }

  protected onFiberTypeChange(type: FiberType): void {
    const color = FIBER_META[type].color;
    this.linkForm.controls.color.setValue(color);
    this.draftFiberColor.set(color);
  }

  protected setFiberColor(color: string): void {
    this.linkForm.controls.color.setValue(color);
    this.draftFiberColor.set(color);
  }

  protected saveLink(): void {
    if (this.linkForm.invalid || this.saving()) {
      this.linkForm.markAllAsTouched();
      return;
    }
    const raw = this.linkForm.getRawValue();
    if (raw.fromNodeId === raw.toNodeId) {
      this.toast.error('El nodo origen y el nodo destino deben ser diferentes.');
      return;
    }
    const current = this.editingLink();
    const payload = {
      name: raw.name.trim() || null,
      fromNodeId: raw.fromNodeId,
      toNodeId: raw.toNodeId,
      fiberType: raw.fiberType,
      color: raw.color,
      waypoints: this.draftWaypoints(),
    };

    this.saving.set(true);
    const request$ = current
      ? this.api.updateFiberLink(current.id, payload)
      : this.api.createFiberLink(payload);

    request$.subscribe({
      next: (savedLink) => {
        this.saving.set(false);
        this.linkModalOpen.set(false);
        this.editingLink.set(null);
        this.tracingFiber.set(false);
        this.draftWaypoints.set([]);
        const strands = Number(raw.strands) as FiberStrandCount;
        const prev = this.zonesConfig();
        this.persistZonesConfig({
          ...prev,
          linkMeta: { ...prev.linkMeta, [savedLink.id]: { strands } },
        });
        this.toast.success(
          current
            ? `Trazado de fibra (${strands} Hilos) actualizado.`
            : `Conexion de fibra (${strands} Hilos) guardada.`,
        );
        this.fiberLinks.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  protected confirmDeleteLink(link: FiberLink): void {
    this.deletingLink.set(link);
  }

  // ---------- Linea de vista (Torre <-> Antena) ----------

  protected openCreateLos(): void {
    if (!this.canFiberLinks()) {
      return;
    }
    const towers = this.zoneTowers();
    const allZoneAntennas = this.zoneAntennas();
    if (towers.length === 0) {
      this.toast.error('Registra al menos un nodo tipo Torre en esta zona para trazar una linea de vista.');
      return;
    }
    if (allZoneAntennas.length === 0) {
      this.toast.error('Registra al menos un nodo tipo Antena en esta zona para trazar una linea de vista.');
      return;
    }
    this.editingLos.set(null);
    const availableAntennas = this.availableLosAntennas();
    if (availableAntennas.length === 0) {
      this.toast.info('Todas las antenas de esta zona ya tienen una linea de vista conectada.');
      return;
    }
    this.losTowerSearch.set('');
    this.losAntennaSearch.set('');
    this.losTowerId.set(towers[0].id);
    this.losAntennaId.set(availableAntennas[0].id);
    this.losColor.set('#38bdf8');
    this.losForm.reset({
      name: '',
      towerId: towers[0].id,
      antennaId: availableAntennas[0].id,
      color: '#38bdf8',
      notes: '',
    });
    this.losModalOpen.set(true);
  }

  protected openEditLos(link: FiberLink): void {
    if (!this.canFiberLinks()) {
      return;
    }
    const fromNode = this.nodesById().get(link.fromNodeId);
    const toNode = this.nodesById().get(link.toNodeId);
    const fromIsTower = fromNode && this.nodeKind(fromNode) === 'TOWER';
    const toIsTower = toNode && this.nodeKind(toNode) === 'TOWER';
    const towerId = fromIsTower ? link.fromNodeId : toIsTower ? link.toNodeId : link.fromNodeId;
    const antennaId = towerId === link.fromNodeId ? link.toNodeId : link.fromNodeId;
    const color = link.color || '#38bdf8';
    const notes = this.linkMetaOf(link.id)?.notes ?? '';

    this.editingLos.set(link);
    this.losTowerSearch.set('');
    this.losAntennaSearch.set('');
    this.losTowerId.set(towerId);
    this.losAntennaId.set(antennaId);
    this.losColor.set(color);
    this.losForm.reset({
      name: link.name ?? '',
      towerId,
      antennaId,
      color,
      notes,
    });
    this.losModalOpen.set(true);
  }

  protected onLosTowerChange(nodeId: string): void {
    this.losTowerId.set(nodeId);
  }

  protected onLosAntennaChange(nodeId: string): void {
    this.losAntennaId.set(nodeId);
  }

  protected onLosTowerSearchChange(value: string): void {
    this.losTowerSearch.set(value);
    const matches = this.filteredLosTowers();
    const current = this.losForm.controls.towerId.value;
    if (!matches.some((t) => t.id === current)) {
      const nextId = matches[0]?.id ?? '';
      this.losForm.controls.towerId.setValue(nextId);
      this.losTowerId.set(nextId);
    }
  }

  protected onLosAntennaSearchChange(value: string): void {
    this.losAntennaSearch.set(value);
    const matches = this.filteredLosAntennas();
    const current = this.losForm.controls.antennaId.value;
    if (!matches.some((a) => a.id === current)) {
      const nextId = matches[0]?.id ?? '';
      this.losForm.controls.antennaId.setValue(nextId);
      this.losAntennaId.set(nextId);
    }
  }

  protected setLosColor(color: string): void {
    this.losForm.controls.color.setValue(color);
    this.losColor.set(color);
  }

  protected saveLos(): void {
    if (this.losForm.invalid || this.saving()) {
      this.losForm.markAllAsTouched();
      return;
    }
    const raw = this.losForm.getRawValue();
    if (raw.towerId === raw.antennaId) {
      this.toast.error('La torre y la antena deben ser nodos diferentes.');
      return;
    }
    const current = this.editingLos();
    const payload = {
      name: raw.name.trim() || null,
      fromNodeId: raw.towerId,
      toNodeId: raw.antennaId,
      fiberType: 'DROP' as FiberType,
      color: raw.color || '#38bdf8',
      waypoints: [] as FiberPoint[],
    };

    this.saving.set(true);
    const request$ = current
      ? this.api.updateFiberLink(current.id, payload)
      : this.api.createFiberLink(payload);

    request$.subscribe({
      next: (savedLink) => {
        this.saving.set(false);
        this.losModalOpen.set(false);
        this.editingLos.set(null);
        const notes = raw.notes.trim();
        const prev = this.zonesConfig();
        const meta: CoverageLinkMeta = {
          kind: 'LINE_OF_SIGHT',
          ...(notes ? { notes } : {}),
        };
        this.persistZonesConfig({
          ...prev,
          linkMeta: { ...prev.linkMeta, [savedLink.id]: meta },
        });
        this.toast.success(
          current ? 'Linea de vista actualizada.' : 'Linea de vista entre Torre y Antena guardada.',
        );
        this.fiberLinks.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  protected removeLink(): void {
    const target = this.deletingLink();
    if (!target || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.api.deleteFiberLink(target.id).subscribe({
      next: () => {
        this.saving.set(false);
        this.deletingLink.set(null);
        const prev = this.zonesConfig();
        if (prev.linkMeta[target.id]) {
          const nextLinkMeta = { ...prev.linkMeta };
          delete nextLinkMeta[target.id];
          this.persistZonesConfig({ ...prev, linkMeta: nextLinkMeta });
        }
        this.toast.success('Trazado de fibra eliminado.');
        this.fiberLinks.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  protected close(): void {
    this.modalOpen.set(false);
    this.editing.set(null);
    this.deleting.set(null);
    this.managingNapId.set(null);
    this.detailNodeId.set(null);
    this.detailLinkId.set(null);
    this.linkModalOpen.set(false);
    this.editingLink.set(null);
    this.deletingLink.set(null);
    this.losModalOpen.set(false);
    this.editingLos.set(null);
    this.zoneModalOpen.set(false);
    this.editingZone.set(null);
  }

  protected nodeIcon(kind: UiNodeType): string {
    return NODE_ICONS[kind];
  }

  protected nodeColor(kind: UiNodeType): string {
    return NODE_COLORS[kind];
  }

  protected openNodeDetail(node: NetworkNode): void {
    this.detailLinkId.set(null);
    this.detailNodeId.set(node.id);
  }

  protected openLinkDetail(link: FiberLink): void {
    this.detailNodeId.set(null);
    this.detailLinkId.set(link.id);
  }

  protected openEditFromDetail(node: NetworkNode): void {
    this.detailNodeId.set(null);
    this.openEdit(node);
  }

  protected openNapPortsFromDetail(node: NetworkNode): void {
    this.detailNodeId.set(null);
    this.openNapPorts(node);
  }

  protected focusNodeFromDetail(node: NetworkNode): void {
    this.detailNodeId.set(null);
    this.focusNode(node);
  }

  protected openEditLinkFromDetail(link: FiberLink): void {
    this.detailLinkId.set(null);
    if (this.isLineOfSight(link)) {
      this.openEditLos(link);
    } else {
      this.openEditLink(link);
    }
  }

  protected adjustLinkFromDetail(link: FiberLink): void {
    this.detailLinkId.set(null);
    this.startAdjustExistingLink(link);
  }

  protected focusLinkFromDetail(link: FiberLink): void {
    this.detailLinkId.set(null);
    this.focusLink(link);
  }

  protected save(): void {
    if (this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }
    const raw = this.form.getRawValue();
    const uiType = raw.type;
    // dd_ms_network solo conoce el enum POP|NAP|OLT_SITE|TOWER;
    // Mufla se guarda como POP + meta kind='MUFLA' y Antena como TOWER + meta kind='ANTENNA'
    const backendType: NodeType =
      uiType === 'MUFLA' ? 'POP' : uiType === 'ANTENNA' ? 'TOWER' : uiType;
    const napCapacity = uiType === 'NAP' ? (Number(raw.napCapacity) as NapCapacity) : null;
    const current = this.editing();
    this.saving.set(true);

    const request$ = current
      ? this.api.updateNode(current.id, {
          name: raw.name.trim(),
          type: backendType,
          latitude: Number(raw.latitude),
          longitude: Number(raw.longitude),
          status: raw.status,
          napCapacity,
        })
      : this.api.createNode({
          name: raw.name.trim(),
          type: backendType,
          latitude: Number(raw.latitude),
          longitude: Number(raw.longitude),
          napCapacity,
        });

    request$.subscribe({
      next: (node) => {
        this.saving.set(false);
        this.modalOpen.set(false);
        this.editing.set(null);
        this.pickedCoords.set(null);

        const prev = this.zonesConfig();
        const assignedZone = raw.zoneId || this.defaultZone().id;
        const notes = raw.fusionNotes.trim();
        const nextMeta: CoverageNodeMeta = {};
        if (uiType === 'MUFLA') {
          nextMeta.kind = 'MUFLA';
          if (notes) {
            nextMeta.fusionNotes = notes;
          }
        } else if (uiType === 'ANTENNA') {
          nextMeta.kind = 'ANTENNA';
        } else if (uiType === 'NAP') {
          const strandNum = this.selectedNapStrandNumber();
          if (strandNum) {
            nextMeta.strandCount = this.selectedNapStrandCount();
            nextMeta.strandNumber = strandNum;
          }
          if (notes) {
            nextMeta.fusionNotes = notes;
          }
        }

        const nextNodeMeta = { ...prev.nodeMeta };
        if (Object.keys(nextMeta).length > 0) {
          nextNodeMeta[node.id] = nextMeta;
        } else {
          delete nextNodeMeta[node.id];
        }

        this.persistZonesConfig({
          ...prev,
          nodeZones: { ...prev.nodeZones, [node.id]: assignedZone },
          nodeMeta: nextNodeMeta,
        });

        const capInfo = uiType === 'NAP' && node.napCapacity ? ` (1x${node.napCapacity})` : '';
        this.toast.success(
          current
            ? `Nodo "${node.name}"${capInfo} actualizado.`
            : `Nodo "${node.name}"${capInfo} registrado.`,
        );
        this.nodes.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  protected assignClientToNap(): void {
    const nap = this.managingNap();
    if (!nap || this.assignForm.invalid || this.saving()) {
      this.assignForm.markAllAsTouched();
      return;
    }
    const raw = this.assignForm.getRawValue();
    this.saving.set(true);
    this.api
      .assignNapClient(nap.id, {
        clientId: raw.clientId,
        portNumber: raw.portNumber ? Number(raw.portNumber) : null,
      })
      .subscribe({
        next: (updated) => {
          this.saving.set(false);
          this.nodes.update((list) => list.map((n) => (n.id === updated.id ? updated : n)));
          const nextFreeClient = this.clients
            .value()
            .find((c) => c.id !== raw.clientId && !this.clientNapIndex().has(c.id));
          this.selectedPort.set('');
          this.assignForm.reset({
            clientId: nextFreeClient?.id ?? '',
            portNumber: '',
          });
          this.toast.success(
            `Cliente asignado a ${updated.name} (${updated.usedPorts}/${updated.napCapacity} puertos ocupados).`,
          );
          this.nodes.reload();
        },
        error: (err: unknown) => {
          this.saving.set(false);
          this.toast.error(describeHttpError(err));
        },
      });
  }

  protected unassignFromNap(assignment: NapPortAssignment): void {
    const nap = this.managingNap();
    if (!nap || this.busyAssignmentId()) {
      return;
    }
    this.busyAssignmentId.set(assignment.id);
    this.api.unassignNapClient(nap.id, assignment.id).subscribe({
      next: (updated) => {
        this.busyAssignmentId.set(null);
        this.nodes.update((list) => list.map((n) => (n.id === updated.id ? updated : n)));
        this.toast.success(`Puerto #${assignment.portNumber} liberado en ${updated.name}.`);
        this.nodes.reload();
      },
      error: (err: unknown) => {
        this.busyAssignmentId.set(null);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  protected removeNode(): void {
    const node = this.deleting();
    if (!node || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.api.deleteNode(node.id).subscribe({
      next: () => {
        this.saving.set(false);
        this.deleting.set(null);
        const prevZones = this.zonesConfig();
        if (prevZones.nodeZones[node.id] || prevZones.nodeMeta[node.id]) {
          const nextNodeZones = { ...prevZones.nodeZones };
          const nextNodeMeta = { ...prevZones.nodeMeta };
          delete nextNodeZones[node.id];
          delete nextNodeMeta[node.id];
          this.persistZonesConfig({ ...prevZones, nodeZones: nextNodeZones, nodeMeta: nextNodeMeta });
        }
        this.toast.success(`Nodo "${node.name}" eliminado.`);
        this.nodes.reload();
        this.fiberLinks.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  protected toggleNapSummaryFilter(status: NapOccupancyStatus): void {
    this.activeTableTab.set('nodes');
    if (this.napFilter() === status) {
      this.napFilter.set('ALL');
    } else {
      this.typeFilter.set('NAP');
      this.napFilter.set(status);
    }
  }

  protected toggleTypeSummaryFilter(type: UiNodeType): void {
    this.activeTableTab.set('nodes');
    if (this.typeFilter() === type) {
      this.typeFilter.set('ALL');
      this.napFilter.set('ALL');
    } else {
      this.typeFilter.set(type);
      if (type !== 'NAP') {
        this.napFilter.set('ALL');
      }
    }
  }

  protected setMapStyle(styleId: MapStyleId): void {
    this.mapStyle.set(styleId);
    this.applyBaseLayers(styleId);
  }

  protected reloadAll(): void {
    this.nodes.reload();
    this.fiberLinks.reload();
  }

  private draftPolylineCoords(): [number, number][] {
    const from = this.nodesById().get(this.draftFromNodeId());
    const to = this.nodesById().get(this.draftToNodeId());
    if (!from || !to) {
      return [];
    }
    return [
      [from.latitude, from.longitude],
      ...this.draftWaypoints().map((p) => [p.lat, p.lon] as [number, number]),
      [to.latitude, to.longitude],
    ];
  }

  private leaflet(): LeafletStatic | undefined {
    return (window as unknown as { L?: LeafletStatic }).L;
  }

  private ensureMap(host: HTMLDivElement): void {
    const L = this.leaflet();
    if (!L) {
      this.leafletReady.set(false);
      return;
    }
    this.leafletReady.set(true);
    if (this.map) {
      return;
    }
    const map = L.map(host, { zoomControl: true, scrollWheelZoom: true }).setView(
      DEFAULT_CENTER,
      DEFAULT_ZOOM,
    );
    this.map = map;
    this.applyBaseLayers(this.mapStyle());
    this.fiberLayer = L.layerGroup().addTo(map);
    this.draftFiberLayer = L.layerGroup().addTo(map);
    this.markersLayer = L.layerGroup().addTo(map);
    map.on('click', (e) => {
      const lat = Number(e.latlng.lat.toFixed(6));
      const lon = Number(e.latlng.lng.toFixed(6));
      if (this.relocatingNodeId()) {
        this.relocateCoords.set({ lat, lon });
        return;
      }
      if (this.tracingFiber()) {
        this.draftWaypoints.update((pts) => [...pts, { lat, lon }]);
        return;
      }
      this.pickedCoords.set({ lat, lon });
    });

    map.on('zoomend', () => {
      this.hasInitialFit = true;
    });
    map.on('dragend', () => {
      this.hasInitialFit = true;
    });

    const onHostClick = (ev: MouseEvent) => {
      const targetEl = ev.target as HTMLElement | null;
      const detailNodeBtn = targetEl?.closest?.('[data-detail-node]') as HTMLElement | null;
      if (detailNodeBtn) {
        const nodeId = detailNodeBtn.getAttribute('data-detail-node');
        const target = nodeId ? this.nodesById().get(nodeId) : null;
        if (target) {
          ev.stopPropagation();
          this.map?.closePopup?.();
          this.openNodeDetail(target);
        }
        return;
      }

      const detailLinkBtn = targetEl?.closest?.('[data-detail-link]') as HTMLElement | null;
      if (detailLinkBtn) {
        const linkId = detailLinkBtn.getAttribute('data-detail-link');
        const targetLink = linkId ? this.fiberLinks.value().find((l) => l.id === linkId) : null;
        if (targetLink) {
          ev.stopPropagation();
          this.map?.closePopup?.();
          this.openLinkDetail(targetLink);
        }
        return;
      }

      const adjustLinkBtn = targetEl?.closest?.('[data-adjust-link]') as HTMLElement | null;
      if (adjustLinkBtn) {
        const linkId = adjustLinkBtn.getAttribute('data-adjust-link');
        const targetLink = linkId ? this.fiberLinks.value().find((l) => l.id === linkId) : null;
        if (targetLink) {
          ev.stopPropagation();
          this.map?.closePopup?.();
          this.startAdjustExistingLink(targetLink);
        }
        return;
      }

      const editLosBtn = targetEl?.closest?.('[data-edit-los]') as HTMLElement | null;
      if (editLosBtn) {
        const linkId = editLosBtn.getAttribute('data-edit-los');
        const targetLink = linkId ? this.fiberLinks.value().find((l) => l.id === linkId) : null;
        if (targetLink) {
          ev.stopPropagation();
          this.map?.closePopup?.();
          this.openEditLos(targetLink);
        }
        return;
      }

      const relocateBtn = targetEl?.closest?.('[data-relocate-node]') as HTMLElement | null;
      if (relocateBtn) {
        const nodeId = relocateBtn.getAttribute('data-relocate-node');
        const target = nodeId ? this.nodesById().get(nodeId) : null;
        if (target) {
          ev.stopPropagation();
          this.map?.closePopup?.();
          this.startRelocateNode(target);
        }
      }
    };
    host.addEventListener('click', onHostClick);
    this.destroyRef.onDestroy(() => host.removeEventListener('click', onHostClick));

    let rafId: number | null = null;
    const scheduleResize = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      rafId = requestAnimationFrame(() => {
        rafId = null;
        this.map?.invalidateSize();
      });
    };

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => scheduleResize());
      ro.observe(host);
      this.destroyRef.onDestroy(() => ro.disconnect());
    }
    window.addEventListener('resize', scheduleResize);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('resize', scheduleResize);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    });

    setTimeout(() => this.map?.invalidateSize(), 150);
  }

  private applyBaseLayers(styleId: MapStyleId): void {
    const L = this.leaflet();
    if (!L || !this.map) {
      return;
    }
    for (const layer of this.activeTileLayers) {
      layer.remove();
    }
    this.activeTileLayers = [];

    const spec = MAP_STYLES.find((s) => s.id === styleId) ?? MAP_STYLES[0];
    for (const tile of spec.layers) {
      const layer = L.tileLayer(tile.url, {
        maxZoom: tile.maxZoom,
        ...(tile.maxNativeZoom !== undefined ? { maxNativeZoom: tile.maxNativeZoom } : {}),
        attribution: tile.attribution,
        ...(tile.opacity !== undefined ? { opacity: tile.opacity } : {}),
      }).addTo(this.map);
      this.activeTileLayers.push(layer);
    }
  }

  private renderFiberLinks(
    links: FiberLink[],
    nodesMap: Map<string, NetworkNode>,
    excludeLinkId: string | null = null,
    relocateOverride: { nodeId: string; lat: number; lon: number } | null = null,
  ): void {
    const L = this.leaflet();
    if (!L || !this.map || !this.fiberLayer) {
      return;
    }
    this.fiberLayer.clearLayers();

    for (const link of links) {
      if (excludeLinkId && link.id === excludeLinkId) {
        continue;
      }
      const from = nodesMap.get(link.fromNodeId);
      const to = nodesMap.get(link.toNodeId);
      if (!from || !to) {
        continue;
      }
      const fromPos: [number, number] =
        relocateOverride && relocateOverride.nodeId === from.id
          ? [relocateOverride.lat, relocateOverride.lon]
          : [from.latitude, from.longitude];
      const toPos: [number, number] =
        relocateOverride && relocateOverride.nodeId === to.id
          ? [relocateOverride.lat, relocateOverride.lon]
          : [to.latitude, to.longitude];
      const isLos = this.isLineOfSight(link);
      const coords: [number, number][] = isLos
        ? [fromPos, toPos]
        : [
            fromPos,
            ...(link.waypoints ?? []).map((p) => [p.lat, p.lon] as [number, number]),
            toPos,
          ];
      const meta = FIBER_META[link.fiberType] ?? FIBER_META.DISTRIBUTION;
      const color = isLos ? link.color || '#38bdf8' : link.color || meta.color;
      const strands = this.linkStrandCount(link.id);
      const distText = this.formatDistance(polylineDistanceMeters(coords));
      const title = escapeHtml(link.name || `${from.name} → ${to.name}`);

      // Contorno sutil para contraste sobre satelite o relieve
      L.polyline(coords, {
        color: '#ffffff',
        weight: isLos ? 2.8 : meta.weight + 3,
        opacity: isLos ? 0.38 : 0.65,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
        ...(isLos ? { dashArray: '7 5' } : {}),
      }).addTo(this.fiberLayer);

      if (isLos) {
        const losNotes = this.linkMetaOf(link.id)?.notes;
        const losNotesHtml = losNotes
          ? `<div style="margin-top:4px;font-size:11px;color:#475569;white-space:pre-line">${escapeHtml(losNotes)}</div>`
          : '';
        const editLosBtnHtml = this.canFiberLinks()
          ? `<button type="button" data-edit-los="${escapeHtml(link.id)}" class="coverage-popup-btn is-outline">
              <i class="fas fa-pen"></i> Editar
            </button>`
          : '';
        L.polyline(coords, {
          color,
          weight: 1.6,
          opacity: 0.95,
          dashArray: '7 5',
          lineCap: 'round',
          lineJoin: 'round',
        })
          .bindPopup(
            `<div style="min-width:215px;font-family:inherit">
              <strong style="font-size:13px">${title}</strong><br/>
              <span style="font-size:11px;color:#475569">${escapeHtml(from.name)} &harr; ${escapeHtml(to.name)}</span>
              <div style="margin-top:4px;font-size:11px;font-weight:700;color:${escapeHtml(color)}">
                <i class="fas fa-wifi"></i> Linea de vista · ${escapeHtml(distText)}
              </div>
              ${losNotesHtml}
              <div class="coverage-popup-actions">
                <button type="button" data-detail-link="${escapeHtml(link.id)}" class="coverage-popup-btn">
                  <i class="fas fa-eye"></i> Ver detallado
                </button>
                ${editLosBtnHtml}
              </div>
            </div>`,
          )
          .addTo(this.fiberLayer);
        continue;
      }

      // Linea principal de fibra optica
      const adjustLinkBtnHtml = this.canFiberLinks()
        ? `<button type="button" data-adjust-link="${escapeHtml(link.id)}" class="coverage-popup-btn is-outline">
            <i class="fas fa-bezier-curve"></i> Ajustar
          </button>`
        : '';
      L.polyline(coords, {
        color,
        weight: meta.weight,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round',
        ...(meta.dashArray ? { dashArray: meta.dashArray } : {}),
      })
        .bindPopup(
          `<div style="min-width:210px;font-family:inherit">
            <strong style="font-size:13px">${title}</strong><br/>
            <span style="font-size:11px;color:#475569">${escapeHtml(from.name)} &rarr; ${escapeHtml(to.name)}</span>
            <div style="margin-top:4px;font-size:11px;font-weight:700;color:${escapeHtml(color)}">
              ${escapeHtml(meta.text)} · ${strands} Hilos · ${escapeHtml(distText)}
            </div>
            <div class="coverage-popup-actions">
              <button type="button" data-detail-link="${escapeHtml(link.id)}" class="coverage-popup-btn">
                <i class="fas fa-eye"></i> Ver detallado
              </button>
              ${adjustLinkBtnHtml}
            </div>
          </div>`,
        )
        .addTo(this.fiberLayer);
    }
  }

  private renderDraftFiber(
    tracing: boolean,
    fromId: string,
    toId: string,
    waypoints: FiberPoint[],
    color: string,
  ): void {
    const L = this.leaflet();
    if (!L || !this.draftFiberLayer) {
      return;
    }
    this.draftFiberLayer.clearLayers();
    if (!tracing) {
      return;
    }
    const from = this.nodesById().get(fromId);
    const to = this.nodesById().get(toId);
    if (!from || !to) {
      return;
    }

    const buildCoords = (pts: FiberPoint[]): [number, number][] => [
      [from.latitude, from.longitude],
      ...pts.map((p) => [p.lat, p.lon] as [number, number]),
      [to.latitude, to.longitude],
    ];

    const coords = buildCoords(waypoints);

    // Contorno blanco + linea editable en vivo
    const casingLine = L.polyline(coords, {
      color: '#ffffff',
      weight: 7,
      opacity: 0.85,
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(this.draftFiberLayer);

    const previewLine = L.polyline(coords, {
      color,
      weight: 4,
      opacity: 1,
      dashArray: '10 6',
      lineCap: 'round',
      lineJoin: 'round',
    }).addTo(this.draftFiberLayer);

    // 1. Puntos '+' intermedios en la mitad de cada segmento: clic o arrastrar agrega una curva/poste
    for (let seg = 0; seg < coords.length - 1; seg++) {
      const [lat1, lon1] = coords[seg];
      const [lat2, lon2] = coords[seg + 1];
      const midLat = Number(((lat1 + lat2) / 2).toFixed(6));
      const midLon = Number(((lon1 + lon2) / 2).toFixed(6));
      const insertIndex = seg;

      const plusIcon = L.divIcon({
        html: `<div style="
          width:18px;height:18px;border-radius:50%;
          background:rgba(255,255,255,0.92);color:${escapeHtml(color)};
          border:2px solid ${escapeHtml(color)};
          display:grid;place-items:center;
          font-size:12px;font-weight:800;line-height:1;
          box-shadow:0 2px 8px rgba(0,0,0,.35);cursor:grab;"
          title="Arrastra o haz clic para agregar un punto y curvar la fibra">+</div>`,
        className: 'fiber-midpoint-handle',
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      });

      const midMarker = L.marker([midLat, midLon], { icon: plusIcon, draggable: true }).addTo(
        this.draftFiberLayer,
      );

      let dragged = false;
      midMarker.on('drag', (e) => {
        dragged = true;
        const pos = e.target.getLatLng();
        const nextPts = [...waypoints];
        nextPts.splice(insertIndex, 0, { lat: pos.lat, lon: pos.lng });
        const nextCoords = buildCoords(nextPts);
        casingLine.setLatLngs(nextCoords);
        previewLine.setLatLngs(nextCoords);
      });
      midMarker.on('dragend', (e) => {
        const pos = e.target.getLatLng();
        const pt = { lat: Number(pos.lat.toFixed(6)), lon: Number(pos.lng.toFixed(6)) };
        this.draftWaypoints.update((pts) => {
          const next = [...pts];
          next.splice(insertIndex, 0, pt);
          return next;
        });
      });
      midMarker.on('click', (e) => {
        L.DomEvent?.stopPropagation(e);
        if (dragged) {
          dragged = false;
          return;
        }
        this.draftWaypoints.update((pts) => {
          const next = [...pts];
          next.splice(insertIndex, 0, { lat: midLat, lon: midLon });
          return next;
        });
      });
    }

    // 2. Vertices existentes arrastrables (arrastrar para mover, clic derecho o doble clic para eliminar)
    waypoints.forEach((pt, idx) => {
      const vertexIcon = L.divIcon({
        html: `<div style="
          width:16px;height:16px;border-radius:50%;
          background:${escapeHtml(color)};
          border:3px solid #ffffff;
          box-shadow:0 2px 10px rgba(0,0,0,.45);cursor:move;"
          title="Arrastra para mover este punto · Clic derecho o doble clic para quitarlo"></div>`,
        className: 'fiber-vertex-handle',
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      });

      const vertexMarker = L.marker([pt.lat, pt.lon], { icon: vertexIcon, draggable: true }).addTo(
        this.draftFiberLayer!,
      );

      vertexMarker.on('drag', (e) => {
        const pos = e.target.getLatLng();
        const nextPts = waypoints.map((w, i) => (i === idx ? { lat: pos.lat, lon: pos.lng } : w));
        const nextCoords = buildCoords(nextPts);
        casingLine.setLatLngs(nextCoords);
        previewLine.setLatLngs(nextCoords);
      });
      vertexMarker.on('dragend', (e) => {
        const pos = e.target.getLatLng();
        const updatedPt = { lat: Number(pos.lat.toFixed(6)), lon: Number(pos.lng.toFixed(6)) };
        this.draftWaypoints.update((pts) => pts.map((w, i) => (i === idx ? updatedPt : w)));
      });
      vertexMarker.on('contextmenu', (e) => {
        L.DomEvent?.stopPropagation(e);
        L.DomEvent?.preventDefault(e);
        this.draftWaypoints.update((pts) => pts.filter((_, i) => i !== idx));
      });
      vertexMarker.on('dblclick', (e) => {
        L.DomEvent?.stopPropagation(e);
        L.DomEvent?.preventDefault(e);
        this.draftWaypoints.update((pts) => pts.filter((_, i) => i !== idx));
      });
    });
  }

  private renderMarkers(
    list: NetworkNode[],
    relocateOverride: { nodeId: string; lat: number; lon: number } | null = null,
  ): void {
    const L = this.leaflet();
    if (!L || !this.map || !this.markersLayer) {
      return;
    }
    this.markersLayer.clearLayers();

    for (const node of list) {
      const kind = this.nodeKind(node);
      const imageSrc = NODE_IMAGES[kind] ?? null;
      const meta = this.nodeMetaOf(node.id);
      const strandSpec = this.nodeStrandSpec(node);
      const isRelocating = relocateOverride !== null && relocateOverride.nodeId === node.id;
      const lat = isRelocating ? relocateOverride.lat : node.latitude;
      const lon = isRelocating ? relocateOverride.lon : node.longitude;
      const color =
        node.status !== 'ACTIVE'
          ? '#94a3b8'
          : kind === 'NAP' && node.napStatus
            ? NAP_OCCUPANCY_COLORS[node.napStatus]
            : NODE_COLORS[kind];

      const pinSize = isRelocating ? 48 : imageSrc ? 44 : 32;
      const statusBadgeHtml = imageSrc
        ? `<span style="
            position:absolute;left:1px;bottom:1px;
            width:12px;height:12px;border-radius:50%;
            background:${color};
            border:2px solid #fff;
            box-shadow:0 1px 4px rgba(0,0,0,.55);"
            title="${escapeHtml(this.uiTypeLabel(kind).text)}"></span>`
        : '';
      const strandBadgeHtml =
        kind === 'NAP' && strandSpec
          ? `<span style="
              position:absolute;right:0;bottom:1px;
              width:13px;height:13px;border-radius:50%;
              background:${escapeHtml(strandSpec.strandColor.hex)};
              border:2px solid #fff;
              box-shadow:0 1px 4px rgba(0,0,0,.55);"
              title="${escapeHtml(strandSpec.label)}"></span>`
          : '';

      const vectorImgFilter =
        'drop-shadow(0 0 1.6px rgba(255,255,255,0.92)) drop-shadow(0 3px 5px rgba(15,23,42,0.58))';
      const innerVisual = imageSrc
        ? `<img src="${imageSrc}" alt="${escapeHtml(this.uiTypeLabel(kind).text)}" style="width:${isRelocating ? 42 : 40}px;height:${isRelocating ? 42 : 40}px;object-fit:contain;display:block;filter:${vectorImgFilter};" />`
        : `<i class="${NODE_ICONS[kind]}"></i>`;

      const iconHtml = isRelocating
        ? `
          <div class="coverage-pin-relocating" style="--pin-color:${color}" title="Arrastra para mover este nodo o haz clic en el mapa">
            <span class="coverage-pin-pulse"></span>
            <div class="coverage-pin-core" style="background:${imageSrc ? 'transparent' : color};border-color:${imageSrc ? color : '#fff'};${imageSrc ? 'box-shadow:none;' : ''}">
              ${innerVisual}
            </div>
          </div>`
        : imageSrc
          ? `
          <div style="
            position:relative;
            width:44px;height:44px;
            background:transparent;
            display:grid;place-items:center;">
            ${innerVisual}
            ${statusBadgeHtml}
            ${strandBadgeHtml}
          </div>`
          : `
          <div style="
            width:32px;height:32px;border-radius:50%;
            background:${color};color:#fff;
            display:grid;place-items:center;
            border:2.5px solid #fff;
            box-shadow:0 6px 16px rgba(15,23,42,.35);
            font-size:13px;">
            ${innerVisual}
          </div>`;

      const icon = L.divIcon({
        html: iconHtml,
        className: isRelocating ? 'coverage-leaflet-pin is-relocating' : 'coverage-leaflet-pin',
        iconSize: [pinSize, pinSize],
        iconAnchor: [pinSize / 2, pinSize / 2],
        popupAnchor: [0, -pinSize / 2],
      });

      const marker = L.marker([lat, lon], {
        icon,
        draggable: isRelocating,
        ...(isRelocating ? { zIndexOffset: 1000 } : {}),
      }).addTo(this.markersLayer);

      if (isRelocating) {
        marker.on('drag', (e) => {
          const pos = e.target.getLatLng();
          this.renderFiberLinks(this.zoneAllLinks(), this.nodesById(), null, {
            nodeId: node.id,
            lat: pos.lat,
            lon: pos.lng,
          });
        });
        marker.on('dragend', (e) => {
          const pos = e.target.getLatLng();
          this.relocateCoords.set({
            lat: Number(pos.lat.toFixed(6)),
            lon: Number(pos.lng.toFixed(6)),
          });
        });
      } else {
        const safeName = escapeHtml(node.name);
        const typeText = escapeHtml(this.uiTypeLabel(kind).text);
        const statusText = escapeHtml(nodeStatusLabel(node.status).text);
        const thumbHtml = imageSrc
          ? `<img src="${imageSrc}" alt="${typeText}" data-detail-node="${escapeHtml(node.id)}" title="Ver informacion detallada" style="width:40px;height:40px;object-fit:contain;background:transparent;flex-shrink:0;cursor:pointer;filter:drop-shadow(0 2px 4px rgba(0,0,0,.28));" />`
          : '';
        let napHtml = '';
        if (kind === 'NAP') {
          const cap = node.napCapacity ?? 8;
          const used = node.usedPorts ?? 0;
          const occ = this.napOccupancyMeta(node);
          napHtml = `<div style="margin-top:4px;font-size:11px;font-weight:700;color:${occ.color}">
            Caja 1x${cap} · ${used}/${cap} puertos · ${escapeHtml(occ.text)}
          </div>`;
          if (strandSpec) {
            const swatchBorder = strandSpec.strandColor.borderHex ?? 'rgba(0,0,0,.22)';
            napHtml += `<div style="margin-top:4px;display:flex;align-items:center;gap:5px;font-size:11px;font-weight:600">
              <span style="display:inline-block;width:11px;height:11px;border-radius:50%;background:${escapeHtml(strandSpec.strandColor.hex)};border:1.5px solid ${escapeHtml(swatchBorder)};flex-shrink:0"></span>
              <span>${escapeHtml(strandSpec.label)}</span>
            </div>`;
          }
        }
        const fusionHtml = meta?.fusionNotes
          ? `<div style="margin-top:5px;padding:5px 7px;border-radius:7px;background:rgba(124,58,237,0.08);font-size:11px;line-height:1.35;white-space:pre-line">
              <b>Fusiones:</b> ${escapeHtml(meta.fusionNotes)}
            </div>`
          : '';
        const moveBtnHtml = this.canMoveNode()
          ? `<button type="button" data-relocate-node="${escapeHtml(node.id)}" class="coverage-popup-btn is-outline">
              <i class="fas fa-arrows-up-down-left-right"></i> Mover
            </button>`
          : '';
        marker.bindPopup(
          `<div style="min-width:215px;max-width:270px;font-family:inherit">
            <div style="display:flex;align-items:center;gap:8px">
              ${thumbHtml}
              <div>
                <strong style="font-size:13px">${safeName}</strong><br/>
                <span style="font-size:11px;color:#475569">${typeText} · ${statusText}</span>
              </div>
            </div>
            ${napHtml}
            ${fusionHtml}
            <div style="margin-top:4px"><code style="font-size:11px;color:#64748b">${node.latitude}, ${node.longitude}</code></div>
            <div class="coverage-popup-actions">
              <button type="button" data-detail-node="${escapeHtml(node.id)}" class="coverage-popup-btn">
                <i class="fas fa-eye"></i> Ver detallado
              </button>
              ${moveBtnHtml}
            </div>
          </div>`,
        );
      }
    }

    // Solo ajusta el zoom automaticamente en la carga inicial o al cambiar de zona/municipio.
    // Asi el zoom elegido por el usuario NUNCA vuelve a un tamano predeterminado tras unos segundos.
    if (relocateOverride) {
      return;
    }
    const shouldAutoFit = !this.hasInitialFit || this.allowAutoFitOnce;
    if (!shouldAutoFit) {
      return;
    }
    if (list.length === 1) {
      this.hasInitialFit = true;
      this.allowAutoFitOnce = false;
      this.map.setView([list[0].latitude, list[0].longitude], 16);
    } else if (list.length > 1) {
      this.hasInitialFit = true;
      this.allowAutoFitOnce = false;
      this.map.fitBounds(
        list.map((n) => [n.latitude, n.longitude] as [number, number]),
        { padding: [40, 40], maxZoom: 17 },
      );
    } else if (this.allowAutoFitOnce) {
      const zone = this.activeZone() ?? this.defaultZone();
      this.hasInitialFit = true;
      this.allowAutoFitOnce = false;
      this.map.setView([zone.latitude, zone.longitude], zone.zoom);
    }
  }

  protected readonly typeLabel = nodeTypeLabel;
  protected readonly statusLabel = nodeStatusLabel;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Distancia total aproximada en metros usando formula de Haversine. */
function polylineDistanceMeters(coords: [number, number][]): number {
  if (coords.length < 2) {
    return 0;
  }
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const [lat1, lon1] = coords[i - 1];
    const [lat2, lon2] = coords[i];
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    total += 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  return total;
}
