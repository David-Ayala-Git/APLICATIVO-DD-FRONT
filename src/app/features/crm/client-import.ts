import { Client, Plan } from '../../core/models';
import { normalize } from '../../shared/format';

export interface ParsedClientRow {
  rowNumber: number;
  rawCode: string;
  normalizedCode: string | null;
  fullName: string;
  document: string;
  phone: string | null;
  address: string | null;
  rawPlan: string;
  planId: string | null;
  planName: string | null;
  errors: string[];
  warnings: string[];
}

export interface ClientImportParseResult {
  rows: ParsedClientRow[];
  error: string | null;
}

type ColumnKey = 'clientCode' | 'fullName' | 'document' | 'phone' | 'address' | 'plan';

const HEADER_ALIASES: Record<ColumnKey, string[]> = {
  clientCode: ['codigo', 'codigo cliente', 'cod', 'cod cliente', 'clientcode', 'client code', 'codigo_cliente', 'client_code', 'id cliente'],
  fullName: ['nombre', 'nombre completo', 'nombres', 'cliente', 'razon social', 'fullname', 'full name', 'full_name', 'nombre_completo', 'name'],
  document: ['documento', 'cedula', 'cc', 'nit', 'identificacion', 'dni', 'num documento', 'numero documento', 'document', 'doc'],
  phone: ['telefono', 'celular', 'tel', 'movil', 'whatsapp', 'phone', 'contacto'],
  address: ['direccion', 'dir', 'domicilio', 'ubicacion', 'address', 'barrio'],
  plan: ['plan', 'nombre plan', 'plan nombre', 'plan_nombre', 'planid', 'plan id', 'plan_id', 'servicio'],
};

const TEMPLATE_CSV = [
  'codigo;nombre_completo;documento;telefono;direccion;plan',
  '0100;Maria Fernanda Lopez;1085234567;3104567890;Cra 5 #12-30 Centro;Fibra 100 Mbps',
  ';Carlos Andres Gomez;1085987654;3129876543;Barrio San Jose Casa 4;',
].join('\r\n');

/** Genera el archivo CSV de ejemplo con BOM UTF-8 para abrir directo en Excel. */
export function buildClientTemplateBlob(): Blob {
  return new Blob(['\uFEFF' + TEMPLATE_CSV], { type: 'text/csv;charset=utf-8;' });
}

/**
 * Parsea un archivo .csv, .txt o .xlsx y valida cada fila contra los clientes
 * y planes actuales del proveedor.
 */
export async function parseClientsFile(
  file: File,
  existingClients: Client[],
  plans: Plan[],
): Promise<ClientImportParseResult> {
  const lowerName = file.name.toLowerCase();
  let matrix: string[][];

  try {
    if (lowerName.endsWith('.xlsx')) {
      const buffer = await file.arrayBuffer();
      matrix = await parseXlsxFirstSheet(buffer);
    } else if (lowerName.endsWith('.csv') || lowerName.endsWith('.txt')) {
      const text = await readTextSmart(file);
      matrix = parseDelimitedText(text);
    } else {
      return {
        rows: [],
        error: 'Formato no soportado. Sube un archivo .csv o .xlsx (Excel).',
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'No se pudo leer el archivo.';
    return { rows: [], error: msg };
  }

  return buildValidatedRows(matrix, existingClients, plans);
}

/** Construye y valida filas a partir de una matriz de celdas (fila 0 = encabezados). */
export function buildValidatedRows(
  rawMatrix: string[][],
  existingClients: Client[],
  plans: Plan[],
): ClientImportParseResult {
  const nonEmpty = rawMatrix
    .map((cells, idx) => ({ cells: cells.map((c) => (c ?? '').trim()), originalRow: idx + 1 }))
    .filter((entry) => entry.cells.some((c) => c.length > 0));

  if (nonEmpty.length < 2) {
    return {
      rows: [],
      error: 'El archivo debe incluir una fila de encabezados y al menos un cliente.',
    };
  }

  const headerRow = nonEmpty[0].cells;
  const colIndex = mapHeaders(headerRow);

  if (colIndex.fullName === undefined || colIndex.document === undefined) {
    return {
      rows: [],
      error:
        'No se encontraron las columnas obligatorias "nombre_completo" (o "nombre") y "documento" (o "cedula"). Descarga la plantilla para ver el formato.',
    };
  }

  const existingCodes = new Set(
    existingClients.map((c) => (c.clientCode ?? '').trim()).filter(Boolean),
  );
  const existingDocs = new Set(
    existingClients.map((c) => normalizeDoc(c.document)).filter(Boolean),
  );
  const seenCodes = new Set<string>();
  const seenDocs = new Set<string>();

  const plansById = new Map(plans.map((p) => [p.id.toLowerCase(), p]));
  const plansByName = new Map(plans.map((p) => [normalize(p.name), p]));

  const rows: ParsedClientRow[] = [];

  for (let i = 1; i < nonEmpty.length; i++) {
    const { cells, originalRow } = nonEmpty[i];
    const get = (key: ColumnKey): string => {
      const idx = colIndex[key];
      return idx !== undefined ? (cells[idx] ?? '').trim() : '';
    };

    const rawCode = get('clientCode');
    const fullName = get('fullName');
    const document = get('document');
    const phone = get('phone') || null;
    const address = get('address') || null;
    const rawPlan = get('plan');

    const errors: string[] = [];
    const warnings: string[] = [];

    if (!fullName) {
      errors.push('Falta el nombre completo.');
    }
    if (!document) {
      errors.push('Falta el documento.');
    } else {
      const normDoc = normalizeDoc(document);
      if (existingDocs.has(normDoc)) {
        errors.push(`El documento ${document} ya existe en el CRM.`);
      } else if (seenDocs.has(normDoc)) {
        errors.push(`Documento ${document} repetido dentro del archivo.`);
      } else {
        seenDocs.add(normDoc);
      }
    }

    let normalizedCode: string | null = null;
    if (rawCode) {
      if (!/^\d{1,16}$/.test(rawCode)) {
        errors.push('El codigo debe tener solo digitos (ej. 0001).');
      } else {
        const num = Number(rawCode);
        if (!Number.isSafeInteger(num) || num < 1) {
          errors.push('El codigo debe empezar desde 0001.');
        } else {
          normalizedCode = String(num).padStart(4, '0');
          if (existingCodes.has(normalizedCode)) {
            errors.push(`El codigo ${normalizedCode} ya existe en el CRM.`);
          } else if (seenCodes.has(normalizedCode)) {
            errors.push(`Codigo ${normalizedCode} repetido dentro del archivo.`);
          } else {
            seenCodes.add(normalizedCode);
          }
        }
      }
    }

    let planId: string | null = null;
    let planName: string | null = null;
    if (rawPlan) {
      const matched =
        plansById.get(rawPlan.toLowerCase()) ??
        plansByName.get(normalize(rawPlan)) ??
        plans.find((p) => normalize(p.name).includes(normalize(rawPlan)));
      if (matched) {
        planId = matched.id;
        planName = matched.name;
      } else {
        warnings.push(`Plan "${rawPlan}" no encontrado (se creara sin plan).`);
      }
    }

    rows.push({
      rowNumber: originalRow,
      rawCode,
      normalizedCode,
      fullName,
      document,
      phone,
      address,
      rawPlan,
      planId,
      planName,
      errors,
      warnings,
    });
  }

  return { rows, error: null };
}

function mapHeaders(headers: string[]): Partial<Record<ColumnKey, number>> {
  const result: Partial<Record<ColumnKey, number>> = {};
  headers.forEach((raw, idx) => {
    const clean = normalize(raw).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) {
      return;
    }
    for (const [key, aliases] of Object.entries(HEADER_ALIASES) as [ColumnKey, string[]][]) {
      if (result[key] !== undefined) {
        continue;
      }
      if (aliases.some((alias) => normalize(alias).replace(/[_-]+/g, ' ') === clean)) {
        result[key] = idx;
        break;
      }
    }
  });
  return result;
}

function normalizeDoc(value: string): string {
  return value.trim().toLowerCase();
}

/** Lee texto detectando UTF-8 y cayendo a Windows-1252 si Excel guardo en ANSI. */
async function readTextSmart(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (utf8.includes('\uFFFD')) {
    return new TextDecoder('windows-1252').decode(bytes);
  }
  return utf8;
}

/** Parsea CSV / TSV detectando automaticamente coma, punto y coma o tabulador. */
export function parseDelimitedText(raw: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = detectDelimiter(firstLine);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i++;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function detectDelimiter(headerLine: string): string {
  const candidates = [';', ',', '\t'];
  let best = ',';
  let bestCount = -1;
  for (const sep of candidates) {
    const count = headerLine.split(sep).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = sep;
    }
  }
  return bestCount > 0 ? best : ',';
}

// ---------- Lector nativo de Excel (.xlsx) sin dependencias externas ----------

async function parseXlsxFirstSheet(buffer: ArrayBuffer): Promise<string[][]> {
  const entries = await unzipEntries(new Uint8Array(buffer));
  const sharedStringsXml = entries.get('xl/sharedstrings.xml');
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];

  const sheetKey = findFirstSheetKey(entries);
  if (!sheetKey) {
    throw new Error('El archivo .xlsx no contiene ninguna hoja de calculo legible.');
  }

  const sheetXml = entries.get(sheetKey)!;
  return parseSheetXml(sheetXml, sharedStrings);
}

function findFirstSheetKey(entries: Map<string, string>): string | null {
  if (entries.has('xl/worksheets/sheet1.xml')) {
    return 'xl/worksheets/sheet1.xml';
  }
  const sheets = [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort();
  return sheets[0] ?? null;
}

function parseSharedStrings(xml: string): string[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const items = Array.from(doc.getElementsByTagName('si'));
  return items.map((si) => {
    const texts = Array.from(si.getElementsByTagName('t'));
    return texts.map((t) => t.textContent ?? '').join('');
  });
}

function parseSheetXml(xml: string, sharedStrings: string[]): string[][] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const rowNodes = Array.from(doc.getElementsByTagName('row'));
  const matrix: string[][] = [];

  for (const rowNode of rowNodes) {
    const cells = Array.from(rowNode.getElementsByTagName('c'));
    const rowValues: string[] = [];
    let fallbackCol = 0;

    for (const cell of cells) {
      const ref = cell.getAttribute('r');
      const colIdx = ref ? columnRefToIndex(ref) : fallbackCol;
      fallbackCol = colIdx + 1;

      while (rowValues.length <= colIdx) {
        rowValues.push('');
      }

      const type = cell.getAttribute('t');
      if (type === 's') {
        const idxStr = cell.getElementsByTagName('v')[0]?.textContent ?? '';
        const sIdx = Number(idxStr);
        rowValues[colIdx] = Number.isInteger(sIdx) ? (sharedStrings[sIdx] ?? '') : '';
      } else if (type === 'inlineStr') {
        const ts = Array.from(cell.getElementsByTagName('t'));
        rowValues[colIdx] = ts.map((t) => t.textContent ?? '').join('');
      } else {
        rowValues[colIdx] = cell.getElementsByTagName('v')[0]?.textContent ?? '';
      }
    }

    matrix.push(rowValues);
  }

  return matrix;
}

function columnRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+$/, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

/** Extrae las entradas XML relevantes de un archivo ZIP (.xlsx) usando DecompressionStream. */
async function unzipEntries(bytes: Uint8Array): Promise<Map<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Buscar firma End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65_557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('El archivo .xlsx esta danado o no es un libro de Excel valido.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const result = new Map<string, string>();

  let ptr = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) {
      break;
    }
    const method = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen)).toLowerCase();
    ptr += 46 + nameLen + extraLen + commentLen;

    const needed =
      name === 'xl/sharedstrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(name);
    if (!needed) {
      continue;
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compressedSize);

    let unpacked: Uint8Array;
    if (method === 0) {
      unpacked = rawSlice;
    } else if (method === 8) {
      unpacked = await inflateRaw(rawSlice);
    } else {
      throw new Error('Metodo de compresion no soportado en el archivo .xlsx. Guardalo como CSV.');
    }

    result.set(name, decoder.decode(unpacked));
  }

  return result;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Tu navegador no soporta lectura directa de .xlsx. Sube el archivo en formato CSV.');
  }
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}
