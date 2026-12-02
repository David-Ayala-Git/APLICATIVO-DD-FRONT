import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { catchError, of } from 'rxjs';

import { AuthApi } from '../../core/api';
import { AuthService } from '../../core/auth/auth.service';
import { AuditLogEntry, AuditLogQuery, Tenant, UserSummary } from '../../core/models';
import { collection } from '../../core/state/collection';
import { ToastService } from '../../core/ui/toast.service';
import { AsyncStateComponent } from '../../shared/components/async-state.component';
import { ModalComponent } from '../../shared/components/modal.component';
import { PageHeadComponent } from '../../shared/components/page-head.component';
import { StatCardComponent } from '../../shared/components/stat-card.component';
import { StatusBadgeComponent } from '../../shared/components/status-badge.component';
import { TablePagerComponent } from '../../shared/components/table-pager.component';
import { RippleDirective } from '../../shared/directives/ripple.directive';
import { initials, normalize } from '../../shared/format';
import { Label, roleLabel } from '../../shared/labels';
import { paginate } from '../../shared/pagination';
import {
  AUDIT_MODULES,
  ParsedAuditField,
  auditActionLabel,
  auditDayGroupLabel,
  auditModuleMeta,
  parseAuditDetail,
  previewAuditFields,
  relativeAuditTime,
} from './audit-format';

type DatePreset = 'all' | 'today' | '7d' | '30d' | 'custom';
type ViewMode = 'table' | 'timeline';

interface ModuleBreakdownRow {
  key: string;
  label: string;
  icon: string;
  count: number;
  share: number;
}

interface TopActorRow {
  key: string;
  userId: string | null;
  name: string;
  email: string | null;
  role: string | null;
  count: number;
}

interface TimelineGroup {
  dayKey: string;
  label: string;
  items: AuditLogEntry[];
}

@Component({
  selector: 'app-audit',
  imports: [
    DatePipe,
    PageHeadComponent,
    StatCardComponent,
    StatusBadgeComponent,
    AsyncStateComponent,
    ModalComponent,
    TablePagerComponent,
    RippleDirective,
  ],
  templateUrl: './audit.component.html',
})
export class AuditComponent {
  private readonly api = inject(AuthApi);
  private readonly toast = inject(ToastService);
  protected readonly auth = inject(AuthService);

  protected readonly isSuperAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  protected readonly moduleOptions = AUDIT_MODULES;

  // Modo de visualizacion y panel analitico
  protected readonly viewMode = signal<ViewMode>('table');
  protected readonly showInsights = signal<boolean>(true);
  protected readonly datePreset = signal<DatePreset>('all');

  // Filtros remotos (enviados al backend al consultar)
  protected readonly moduleFilter = signal<string>('ALL');
  protected readonly userFilter = signal<string>('ALL');
  protected readonly tenantFilter = signal<string>('ALL');
  protected readonly fromDate = signal<string>('');
  protected readonly toDate = signal<string>('');
  protected readonly limitFilter = signal<number>(200);

  // Filtro rapido local sobre los registros cargados
  protected readonly search = signal<string>('');

  // Modal de detalle de evento
  protected readonly selectedEntry = signal<AuditLogEntry | null>(null);

  protected readonly users = collection(
    () => this.api.users().pipe(catchError(() => of([] as UserSummary[]))),
    [] as UserSummary[],
  );

  protected readonly tenants = collection(
    () =>
      this.isSuperAdmin()
        ? this.api.tenants().pipe(catchError(() => of([] as Tenant[])))
        : of([] as Tenant[]),
    [] as Tenant[],
  );

  protected readonly logs = collection(
    () => this.api.auditLogs(this.buildQuery()),
    [] as AuditLogEntry[],
  );

  protected readonly hasActiveFilters = computed(
    () =>
      this.moduleFilter() !== 'ALL' ||
      this.userFilter() !== 'ALL' ||
      this.tenantFilter() !== 'ALL' ||
      this.datePreset() !== 'all' ||
      this.fromDate() !== '' ||
      this.toDate() !== '' ||
      this.search().trim() !== '',
  );

  protected readonly filtered = computed(() => {
    const term = normalize(this.search());
    const rows = this.logs.value();
    if (!term) {
      return rows;
    }
    return rows.filter((entry) => {
      const actionText = auditActionLabel(entry.action).text;
      const modText = auditModuleMeta(entry.module).label;
      const haystack = [
        entry.userName,
        entry.userEmail ?? '',
        entry.userRole ?? '',
        entry.action,
        actionText,
        entry.module,
        modText,
        entry.tenantName ?? '',
        entry.tenantId ?? '',
        entry.detail ?? '',
      ].join(' ');
      return normalize(haystack).includes(term);
    });
  });

  protected readonly pager = paginate(this.filtered, 25);

  /** Conteo por modulo sobre el resultado visible (para las pildoras y grafica). */
  protected readonly moduleCounts = computed<Record<string, number>>(() => {
    const counts: Record<string, number> = {};
    for (const r of this.filtered()) {
      counts[r.module] = (counts[r.module] ?? 0) + 1;
    }
    return counts;
  });

  protected readonly moduleBreakdown = computed<ModuleBreakdownRow[]>(() => {
    const rows = this.filtered();
    if (rows.length === 0) {
      return [];
    }
    const counts = this.moduleCounts();
    return Object.entries(counts)
      .map(([key, count]) => {
        const meta = auditModuleMeta(key);
        return {
          key,
          label: meta.label,
          icon: meta.icon,
          count,
          share: Math.round((count / rows.length) * 100),
        };
      })
      .sort((a, b) => b.count - a.count);
  });

  protected readonly topActors = computed<TopActorRow[]>(() => {
    const map = new Map<string, TopActorRow>();
    for (const r of this.filtered()) {
      const key = r.userId || r.userName || 'sistema';
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, {
          key,
          userId: r.userId,
          name: r.userName,
          email: r.userEmail,
          role: r.userRole,
          count: 1,
        });
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
  });

  protected readonly timelineGroups = computed<TimelineGroup[]>(() => {
    const items = this.pager.items();
    const groups: TimelineGroup[] = [];
    const byKey = new Map<string, TimelineGroup>();
    const now = new Date();

    for (const item of items) {
      const dayKey = item.createdAt ? item.createdAt.slice(0, 10) : 'sin-fecha';
      let group = byKey.get(dayKey);
      if (!group) {
        group = {
          dayKey,
          label: item.createdAt ? auditDayGroupLabel(item.createdAt, now) : 'Sin fecha',
          items: [],
        };
        byKey.set(dayKey, group);
        groups.push(group);
      }
      group.items.push(item);
    }
    return groups;
  });

  protected readonly stats = computed(() => {
    const rows = this.filtered();
    const uniqueUsers = new Set(rows.map((r) => r.userId || r.userName).filter(Boolean));
    const breakdown = this.moduleBreakdown();
    const top = breakdown[0] ?? null;

    const todayStr = this.localDateString(new Date());
    const todayCount = rows.filter((r) => {
      if (!r.createdAt) {
        return false;
      }
      return this.localDateString(new Date(r.createdAt)) === todayStr;
    }).length;

    return {
      total: rows.length,
      today: todayCount,
      activeUsers: uniqueUsers.size,
      topModule: top ? top.label : 'Sin datos',
      topModuleCount: top ? top.count : 0,
    };
  });

  protected readonly selectedFields = computed<ParsedAuditField[]>(() => {
    const entry = this.selectedEntry();
    return entry ? parseAuditDetail(entry.detail) : [];
  });

  protected readonly roleLabel = roleLabel;
  protected readonly initials = initials;
  protected readonly auditActionLabel = auditActionLabel;
  protected readonly auditModuleMeta = auditModuleMeta;
  protected readonly previewAuditFields = previewAuditFields;
  protected readonly relativeAuditTime = relativeAuditTime;

  protected badgeTone(badge: Label['badge']): string {
    return badge.replace('badge-', 'tone-');
  }

  protected selectModule(moduleKey: string): void {
    const next = this.moduleFilter() === moduleKey ? 'ALL' : moduleKey;
    this.moduleFilter.set(next);
    this.logs.reload();
  }

  protected selectActor(userId: string | null): void {
    if (!userId) {
      return;
    }
    const next = this.userFilter() === userId ? 'ALL' : userId;
    this.userFilter.set(next);
    this.logs.reload();
  }

  protected applyDatePreset(preset: DatePreset): void {
    this.datePreset.set(preset);
    const today = new Date();
    if (preset === 'all') {
      this.fromDate.set('');
      this.toDate.set('');
      this.logs.reload();
      return;
    }
    if (preset === 'today') {
      const iso = this.localDateString(today);
      this.fromDate.set(iso);
      this.toDate.set(iso);
      this.logs.reload();
      return;
    }
    if (preset === '7d' || preset === '30d') {
      const start = new Date(today);
      start.setDate(today.getDate() - (preset === '7d' ? 6 : 29));
      this.fromDate.set(this.localDateString(start));
      this.toDate.set(this.localDateString(today));
      this.logs.reload();
    }
  }

  protected applyFilters(): void {
    this.logs.reload();
  }

  protected resetFilters(): void {
    this.moduleFilter.set('ALL');
    this.userFilter.set('ALL');
    this.tenantFilter.set('ALL');
    this.datePreset.set('all');
    this.fromDate.set('');
    this.toDate.set('');
    this.limitFilter.set(200);
    this.search.set('');
    this.logs.reload();
  }

  protected openDetail(entry: AuditLogEntry): void {
    this.selectedEntry.set(entry);
  }

  protected closeDetail(): void {
    this.selectedEntry.set(null);
  }

  protected copyRawDetail(entry: AuditLogEntry): void {
    const text = entry.detail || '';
    if (!text) {
      this.toast.info('Este evento no tiene traza adicional para copiar.');
      return;
    }
    navigator.clipboard?.writeText(text).then(
      () => this.toast.success('Traza copiada al portapapeles.'),
      () => this.toast.error('No se pudo copiar al portapapeles.'),
    );
  }

  protected exportCsv(): void {
    const rows = this.filtered();
    if (rows.length === 0) {
      this.toast.info('No hay registros para exportar.');
      return;
    }

    const headers = [
      'Fecha',
      'Usuario',
      'Correo',
      'Rol',
      'Proveedor',
      'Modulo',
      'Accion',
      'Codigo accion',
      'Detalle',
    ];
    const escape = (v: string | null | undefined) => {
      const str = (v ?? '').replace(/\r?\n/g, ' ');
      return `"${str.replace(/"/g, '""')}"`;
    };

    const lines = [
      headers.map(escape).join(','),
      ...rows.map((r) =>
        [
          r.createdAt,
          r.userName,
          r.userEmail ?? '',
          r.userRole ?? '',
          r.tenantName ?? r.tenantId ?? 'Plataforma',
          auditModuleMeta(r.module).label,
          auditActionLabel(r.action).text,
          r.action,
          r.detail ?? '',
        ]
          .map(escape)
          .join(','),
      ),
    ];

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `auditoria-${this.localDateString(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    this.toast.success(`Exportados ${rows.length} registro(s) a CSV.`);
  }

  private localDateString(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  private buildQuery(): AuditLogQuery {
    const query: AuditLogQuery = { limit: this.limitFilter() };
    if (this.moduleFilter() !== 'ALL') {
      query.module = this.moduleFilter();
    }
    if (this.userFilter() !== 'ALL') {
      query.userId = this.userFilter();
    }
    if (this.isSuperAdmin() && this.tenantFilter() !== 'ALL') {
      query.tenantId = this.tenantFilter();
    }
    if (this.fromDate()) {
      query.from = new Date(`${this.fromDate()}T00:00:00`).toISOString();
    }
    if (this.toDate()) {
      query.to = new Date(`${this.toDate()}T23:59:59.999`).toISOString();
    }
    return query;
  }
}
