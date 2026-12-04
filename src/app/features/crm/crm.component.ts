import { Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { catchError, firstValueFrom, of } from 'rxjs';

import { CrmApi, NetworkApi } from '../../core/api';
import { Client, ClientStatus, MikrotikRouter, Plan } from '../../core/models';
import { collection } from '../../core/state/collection';
import { TenantService } from '../../core/state/tenant.service';
import { ToastService } from '../../core/ui/toast.service';
import { describeHttpError } from '../../core/ui/http-error';
import { AsyncStateComponent } from '../../shared/components/async-state.component';
import { ModalComponent } from '../../shared/components/modal.component';
import { PageHeadComponent } from '../../shared/components/page-head.component';
import { StatCardComponent } from '../../shared/components/stat-card.component';
import { StatusBadgeComponent } from '../../shared/components/status-badge.component';
import { TablePagerComponent } from '../../shared/components/table-pager.component';
import { RippleDirective } from '../../shared/directives/ripple.directive';
import { initials, normalize } from '../../shared/format';
import { clientStatusLabel, technologyLabel } from '../../shared/labels';
import { paginate } from '../../shared/pagination';
import {
  ParsedClientRow,
  buildClientTemplateBlob,
  parseClientsFile,
} from './client-import';

type StatusFilter = ClientStatus | 'ALL';

interface BulkImportSummary {
  created: number;
  failed: { rowNumber: number; fullName: string; reason: string }[];
  skippedInvalid: number;
}

/** CRM: listado de clientes con alta, edicion, eliminacion y filtros. dd_ms_crm. */
@Component({
  selector: 'app-crm',
  imports: [
    ReactiveFormsModule,
    PageHeadComponent,
    StatCardComponent,
    StatusBadgeComponent,
    AsyncStateComponent,
    ModalComponent,
    TablePagerComponent,
    RippleDirective,
  ],
  templateUrl: './crm.component.html',
})
export class CrmComponent {
  private readonly api = inject(CrmApi);
  private readonly network = inject(NetworkApi);
  private readonly toast = inject(ToastService);
  private readonly fb = inject(FormBuilder);
  private readonly tenantService = inject(TenantService);

  protected readonly canCreate = this.tenantService.can('crm:create');
  protected readonly canBulkImport = this.tenantService.can('crm:bulk_import');
  protected readonly canEdit = this.tenantService.can('crm:edit');
  protected readonly canDelete = this.tenantService.can('crm:delete');

  protected readonly clients = collection(() => this.api.clients(), [] as Client[]);
  protected readonly plans = collection(() => this.api.plans(), [] as Plan[]);
  /** Vacio si el modulo de red esta apagado o el rol no lo ve: el routerId guardado se conserva igual. */
  protected readonly routers = collection(
    () => this.network.routers().pipe(catchError(() => of([] as MikrotikRouter[]))),
    [] as MikrotikRouter[],
  );

  protected readonly search = signal('');
  protected readonly statusFilter = signal<StatusFilter>('ALL');
  protected readonly saving = signal(false);
  /** null = modal cerrado; un cliente = edicion; 'new' = alta. */
  protected readonly editing = signal<Client | 'new' | null>(null);
  protected readonly deleting = signal<Client | null>(null);
  protected readonly codeMode = signal<'auto' | 'manual'>('auto');
  protected readonly nextAutoCode = signal('0001');

  // Cargue masivo de clientes (.csv / .xlsx)
  protected readonly bulkModalOpen = signal(false);
  protected readonly bulkFileName = signal('');
  protected readonly bulkParseError = signal<string | null>(null);
  protected readonly bulkRows = signal<ParsedClientRow[]>([]);
  protected readonly bulkImporting = signal(false);
  protected readonly bulkProgress = signal({ done: 0, total: 0 });
  protected readonly bulkSummary = signal<BulkImportSummary | null>(null);
  protected readonly bulkDragging = signal(false);

  protected readonly bulkStats = computed(() => {
    const rows = this.bulkRows();
    const valid = rows.filter((r) => r.errors.length === 0);
    return {
      total: rows.length,
      valid: valid.length,
      invalid: rows.length - valid.length,
      withManualCode: valid.filter((r) => r.normalizedCode !== null).length,
      withAutoCode: valid.filter((r) => r.normalizedCode === null).length,
    };
  });

  protected readonly statusOptions: { value: StatusFilter; text: string }[] = [
    { value: 'ALL', text: 'Todos' },
    { value: 'ACTIVE', text: 'Activos' },
    { value: 'SUSPENDED', text: 'Suspendidos' },
    { value: 'RETIRED', text: 'Retirados' },
  ];

  protected readonly form = this.fb.nonNullable.group({
    clientCode: ['', [Validators.pattern(/^(\d{1,16})?$/)]],
    fullName: ['', Validators.required],
    document: ['', Validators.required],
    phone: [''],
    address: [''],
    planId: [''],
    status: ['ACTIVE' as ClientStatus, Validators.required],
    ipAddress: [''],
    onuSerial: [''],
    routerId: [''],
    pppoeUser: [''],
  });

  protected readonly counts = computed(() => {
    const all = this.clients.value();
    return {
      total: all.length,
      active: all.filter((c) => c.status === 'ACTIVE').length,
      suspended: all.filter((c) => c.status === 'SUSPENDED').length,
      retired: all.filter((c) => c.status === 'RETIRED').length,
    };
  });

  /** Planes disponibles para asignar (los habilitados + el actual del cliente en edicion). */
  protected readonly availablePlans = computed(() => {
    const current = this.editing();
    const assignedId = current && current !== 'new' ? current.planId : null;
    return this.plans.value().filter((p) => p.enabled !== false || p.id === assignedId);
  });

  protected readonly filtered = computed(() => {
    const term = normalize(this.search());
    const status = this.statusFilter();
    return this.clients.value().filter((c) => {
      if (status !== 'ALL' && c.status !== status) {
        return false;
      }
      if (!term) {
        return true;
      }
      return [c.clientCode, c.fullName, c.document, c.ipAddress, c.onuSerial, c.address, c.phone]
        .map((v) => normalize(v))
        .some((v) => v.includes(term));
    });
  });

  protected readonly pager = paginate(this.filtered, 10);

  protected planName(planId: string | null): string {
    return this.plans.value().find((p) => p.id === planId)?.name ?? 'Sin plan';
  }

  protected planBadge(planId: string | null) {
    const plan = this.plans.value().find((p) => p.id === planId);
    return technologyLabel(plan?.technology);
  }

  protected statusLabel = clientStatusLabel;
  protected initials = initials;

  protected setCodeMode(mode: 'auto' | 'manual'): void {
    this.codeMode.set(mode);
    if (mode === 'auto') {
      this.form.controls.clientCode.setValue(this.nextAutoCode());
      this.form.controls.clientCode.clearValidators();
    } else {
      this.form.controls.clientCode.setValue('');
      this.form.controls.clientCode.setValidators([
        Validators.required,
        Validators.pattern(/^\d{1,16}$/),
      ]);
    }
    this.form.controls.clientCode.updateValueAndValidity();
  }

  private computeLocalNextCode(): string {
    let max = 0;
    for (const c of this.clients.value()) {
      if (c.clientCode && /^\d+$/.test(c.clientCode)) {
        const n = Number(c.clientCode);
        if (n > max) max = n;
      }
    }
    return String(max + 1).padStart(4, '0');
  }

  protected openCreate(): void {
    if (!this.canCreate()) {
      return;
    }
    const fallbackNext = this.computeLocalNextCode();
    this.nextAutoCode.set(fallbackNext);
    this.codeMode.set('auto');
    this.form.reset({
      clientCode: fallbackNext,
      fullName: '',
      document: '',
      phone: '',
      address: '',
      planId: '',
      status: 'ACTIVE',
      ipAddress: '',
      onuSerial: '',
      routerId: '',
      pppoeUser: '',
    });
    this.form.controls.clientCode.clearValidators();
    this.form.controls.clientCode.updateValueAndValidity();
    this.form.controls.document.enable();
    this.editing.set('new');

    this.api
      .nextClientCode()
      .pipe(catchError(() => of({ nextCode: fallbackNext })))
      .subscribe(({ nextCode }) => {
        this.nextAutoCode.set(nextCode);
        if (this.editing() === 'new' && this.codeMode() === 'auto') {
          this.form.controls.clientCode.setValue(nextCode);
        }
      });
  }

  protected openEdit(client: Client): void {
    if (!this.canEdit()) {
      return;
    }
    this.codeMode.set('manual');
    this.form.reset({
      clientCode: client.clientCode ?? '',
      fullName: client.fullName,
      document: client.document,
      phone: client.phone ?? '',
      address: client.address ?? '',
      planId: client.planId ?? '',
      status: client.status,
      ipAddress: client.ipAddress ?? '',
      onuSerial: client.onuSerial ?? '',
      routerId: client.routerId ?? '',
      pppoeUser: client.pppoeUser ?? '',
    });
    this.form.controls.clientCode.setValidators([Validators.pattern(/^(\d{1,16})?$/)]);
    this.form.controls.clientCode.updateValueAndValidity();
    // el documento es la identidad del cliente: no se cambia desde la edicion
    this.form.controls.document.disable();
    this.editing.set(client);
  }

  protected closeModal(): void {
    this.editing.set(null);
  }

  protected confirmDelete(client: Client): void {
    if (!this.canDelete()) {
      return;
    }
    this.deleting.set(client);
  }

  protected closeDeleteModal(): void {
    if (this.saving()) {
      return;
    }
    this.deleting.set(null);
  }

  protected removeClient(): void {
    const client = this.deleting();
    if (!client || !this.canDelete() || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.api.deleteClient(client.id).subscribe({
      next: () => {
        this.saving.set(false);
        this.deleting.set(null);
        this.toast.success(`Cliente "${client.fullName}" eliminado.`);
        this.clients.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }

  // ---------- Cargue masivo de clientes ----------

  protected openBulkModal(): void {
    if (!this.canBulkImport()) {
      return;
    }
    this.bulkFileName.set('');
    this.bulkParseError.set(null);
    this.bulkRows.set([]);
    this.bulkSummary.set(null);
    this.bulkProgress.set({ done: 0, total: 0 });
    this.bulkDragging.set(false);
    this.bulkModalOpen.set(true);
  }

  protected closeBulkModal(): void {
    if (this.bulkImporting()) {
      return;
    }
    this.bulkModalOpen.set(false);
  }

  protected downloadTemplate(): void {
    const blob = buildClientTemplateBlob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla-clientes-dd.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  protected onBulkFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (file) {
      void this.loadBulkFile(file);
    }
    if (input) {
      input.value = '';
    }
  }

  protected onBulkDragOver(event: DragEvent): void {
    event.preventDefault();
    this.bulkDragging.set(true);
  }

  protected onBulkDragLeave(): void {
    this.bulkDragging.set(false);
  }

  protected onBulkDrop(event: DragEvent): void {
    event.preventDefault();
    this.bulkDragging.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      void this.loadBulkFile(file);
    }
  }

  private async loadBulkFile(file: File): Promise<void> {
    this.bulkFileName.set(file.name);
    this.bulkParseError.set(null);
    this.bulkSummary.set(null);
    const parsed = await parseClientsFile(file, this.clients.value(), this.plans.value());
    if (parsed.error) {
      this.bulkParseError.set(parsed.error);
      this.bulkRows.set([]);
      return;
    }
    this.bulkRows.set(parsed.rows);
  }

  /**
   * Importa los clientes validos. Procesa primero quienes traen codigo manual
   * y luego quienes requieren asignacion automatica para evitar colisiones.
   */
  protected async executeBulkImport(): Promise<void> {
    if (this.bulkImporting()) {
      return;
    }
    const allRows = this.bulkRows();
    const validRows = allRows.filter((r) => r.errors.length === 0);
    if (validRows.length === 0) {
      this.toast.error('No hay filas validas para importar.');
      return;
    }

    const ordered = [
      ...validRows.filter((r) => r.normalizedCode !== null),
      ...validRows.filter((r) => r.normalizedCode === null),
    ];

    this.bulkImporting.set(true);
    this.bulkSummary.set(null);
    this.bulkProgress.set({ done: 0, total: ordered.length });

    let created = 0;
    const failed: BulkImportSummary['failed'] = [];

    for (let i = 0; i < ordered.length; i++) {
      const row = ordered[i];
      try {
        await firstValueFrom(
          this.api.createClient({
            clientCode: row.normalizedCode,
            fullName: row.fullName,
            document: row.document,
            phone: row.phone,
            address: row.address,
            planId: row.planId,
          }),
        );
        created++;
      } catch (err: unknown) {
        failed.push({
          rowNumber: row.rowNumber,
          fullName: row.fullName,
          reason: describeHttpError(err),
        });
      }
      this.bulkProgress.set({ done: i + 1, total: ordered.length });
    }

    this.bulkImporting.set(false);
    this.bulkSummary.set({
      created,
      failed,
      skippedInvalid: allRows.length - validRows.length,
    });

    if (created > 0) {
      this.clients.reload();
      this.toast.success(
        failed.length === 0
          ? `Cargue masivo completado: ${created} cliente(s) creado(s).`
          : `Se crearon ${created} cliente(s) y ${failed.length} presentaron error.`,
      );
    } else {
      this.toast.error('No se pudo crear ningun cliente. Revisa el detalle de errores.');
    }
  }

  protected save(): void {
    const target = this.editing();
    if (!target || this.form.invalid || this.saving()) {
      this.form.markAllAsTouched();
      return;
    }

    const raw = this.form.getRawValue();
    const manualCode = raw.clientCode.trim();
    if ((target === 'new' && this.codeMode() === 'manual') || (target !== 'new' && manualCode)) {
      const normalized = String(Number(manualCode)).padStart(4, '0');
      if (Number(manualCode) < 1) {
        this.toast.error('El codigo del cliente debe empezar desde 0001.');
        return;
      }
      const duplicate = this.clients
        .value()
        .some((c) => c.clientCode === normalized && (target === 'new' || c.id !== target.id));
      if (duplicate) {
        this.toast.error(`Ya existe un cliente con el codigo ${normalized}.`);
        return;
      }
    }

    const planId = raw.planId || null;
    this.saving.set(true);

    const request$ =
      target === 'new'
        ? this.api.createClient({
            clientCode: this.codeMode() === 'manual' ? manualCode : null,
            fullName: raw.fullName,
            document: raw.document,
            phone: raw.phone || null,
            address: raw.address || null,
            planId,
          })
        : this.api.updateClient(target.id, {
            clientCode: manualCode || null,
            fullName: raw.fullName,
            phone: raw.phone || null,
            address: raw.address || null,
            planId,
            status: raw.status,
            ipAddress: raw.ipAddress || null,
            onuSerial: raw.onuSerial || null,
            routerId: raw.routerId || null,
            pppoeUser: raw.pppoeUser || null,
          });

    request$.subscribe({
      next: () => {
        this.saving.set(false);
        this.editing.set(null);
        this.toast.success(
          target === 'new' ? 'Cliente creado.' : 'Cambios guardados en el cliente.',
        );
        this.clients.reload();
      },
      error: (err: unknown) => {
        this.saving.set(false);
        this.toast.error(describeHttpError(err));
      },
    });
  }
}
