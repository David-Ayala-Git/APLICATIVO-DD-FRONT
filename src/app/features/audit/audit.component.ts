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
import { roleLabel } from '../../shared/labels';
import { paginate } from '../../shared/pagination';
import {
  AUDIT_MODULES,
  ParsedAuditField,
  auditActionLabel,
  auditModuleMeta,
  parseAuditDetail,
} from './audit-format';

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

  protected readonly stats = computed(() => {
    const rows = this.filtered();
    const uniqueUsers = new Set(rows.map((r) => r.userId || r.userName).filter(Boolean));
    const countsByModule = new Map<string, number>();
    for (const r of rows) {
      countsByModule.set(r.module, (countsByModule.get(r.module) ?? 0) + 1);
    }
    let topModuleKey: string | null = null;
    let topModuleCount = 0;
    for (const [mod, count] of countsByModule.entries()) {
      if (count > topModuleCount) {
        topModuleKey = mod;
        topModuleCount = count;
      }
    }
    const topModule = topModuleKey ? auditModuleMeta(topModuleKey).label : 'Sin datos';

    const todayStr = new Date().toISOString().slice(0, 10);
    const todayCount = rows.filter((r) => r.createdAt?.slice(0, 10) === todayStr).length;

    return {
      total: rows.length,
      today: todayCount,
      activeUsers: uniqueUsers.size,
      topModule,
      topModuleCount,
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
  protected readonly parseAuditDetail = parseAuditDetail;

  protected applyFilters(): void {
    this.logs.reload();
  }

  protected resetFilters(): void {
    this.moduleFilter.set('ALL');
    this.userFilter.set('ALL');
    this.tenantFilter.set('ALL');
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

  protected previewFields(detail: string | null): ParsedAuditField[] {
    return parseAuditDetail(detail).slice(0, 3);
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
    a.download = `auditoria-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    this.toast.success(`Exportados ${rows.length} registro(s) a CSV.`);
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
