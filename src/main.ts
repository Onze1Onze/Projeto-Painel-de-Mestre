import OBR from "@owlbear-rodeo/sdk";
import "./style.css";

type SheetLink = {
  id: string;
  url: string;
  spreadsheetId: string;
  gid?: string;
  addedAt: number;
};

type Resource = { current: number; max: number };
type AttributeSet = { agi: number; for: number; int: number; pre: number; vig: number };
type CombatSet = { defense: string; dodge: string; block: string };
type Skill = { name: string; value: number };
type AgentSheet = {
  name: string;
  className: string;
  origin: string;
  path: string;
  rank: string;
  nex: string;
  pm: string;
  pp: string;
  resources: { hp: Resource; san: Resource; pe: Resource };
  attributes: AttributeSet;
  combat: CombatSet;
  skills: Skill[];
  refreshedAt: number;
};

type SheetState = {
  link: SheetLink;
  data?: AgentSheet;
  error?: string;
  loading: boolean;
};

const EXTENSION_ID = "com.onze.paineldemestre";
const ROOM_KEY = `${EXTENSION_ID}/sheets`;
const REFRESH_INTERVAL = 20_000;
const MAX_SHEETS = 20;
const DEFAULT_AGENT_TAB = "\u007fInformações de Agente";

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Elemento raiz não encontrado.");

let isGM = false;
let links: SheetLink[] = [];
let states = new Map<string, SheetState>();
let selectedId: string | null = null;
let formOpen = false;
let refreshTimer: number | undefined;
let unsubMetadata: (() => void) | undefined;
let isSaving = false;

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] ?? char);
}

function clean(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function extractGid(url: URL): string | undefined {
  const queryGid = url.searchParams.get("gid");
  if (queryGid && /^\d+$/.test(queryGid)) return queryGid;
  const hashGid = url.hash.match(/(?:^#|[?&])gid=(\d+)/i)?.[1];
  return hashGid;
}

function parseSheetLink(raw: string): SheetLink {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Cole um link válido do Google Sheets.");
  }
  if (url.hostname !== "docs.google.com" || !url.pathname.includes("/spreadsheets/")) {
    throw new Error("Use o link de uma planilha do Google Sheets.");
  }
  const match = url.pathname.match(/\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/i);
  if (!match?.[1]) throw new Error("Não consegui identificar essa planilha.");
  return {
    id: makeId(),
    url: url.toString(),
    spreadsheetId: match[1],
    gid: extractGid(url),
    addedAt: Date.now(),
  };
}

function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];

    if (char === '"') {
      if (quoted && input[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && input[i + 1] === "\n") i += 1;

      // Preserve every row, including a row containing only empty cells.
      // Removing blank rows shifts all subsequent A1 coordinates.
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }

  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

function columnIndex(column: string): number {
  let result = 0;
  for (const char of column.toUpperCase()) result = result * 26 + char.charCodeAt(0) - 64;
  return result - 1;
}

function cell(rows: string[][], address: string): string {
  const match = address.match(/^([A-Z]+)(\d+)$/i);
  if (!match) return "";
  const row = Number(match[2]) - 1;
  const col = columnIndex(match[1]);
  return clean(rows[row]?.[col] ?? "");
}

function numberCell(rows: string[][], address: string): number {
  const raw = cell(rows, address);
  if (!raw) return 0;
  if (raw.startsWith("#")) {
    throw new Error("A célula " + address + " retornou " + raw + ". Verifique a fórmula na planilha.");
  }
  const normalized = raw.replace(/\s/g, "").replace(",", ".");
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    throw new Error("A célula " + address + " contém um valor não numérico: " + raw);
  }
  return parsed;
}

function displayNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
}

function parseAgent(rows: string[][]): AgentSheet {
  const name = cell(rows, "D3");
  if (!name) throw new Error("Não encontrei o nome do agente na célula D3. Confira se o link aponta para a aba Informações de Agente.");

  const skills: Skill[] = [];
  for (let row = 10; row <= 37; row += 1) {
    const skillName = cell(rows, `AA${row}`);
    const raw = cell(rows, `AG${row}`).replace(",", ".");
    const value = Number.parseFloat(raw);
    if (skillName && Number.isFinite(value)) skills.push({ name: skillName, value });
  }
  skills.sort((a, b) => b.value - a.value);

  return {
    name,
    className: cell(rows, "J3") || "Classe não definida",
    origin: cell(rows, "D4") || "Origem não definida",
    path: cell(rows, "J4"),
    rank: cell(rows, "P3"),
    nex: cell(rows, "T4"),
    pm: cell(rows, "X3"),
    pp: cell(rows, "X4"),
    resources: {
      hp: { current: numberCell(rows, "M9"), max: numberCell(rows, "Q9") },
      san: { current: numberCell(rows, "F9"), max: numberCell(rows, "J9") },
      pe: { current: numberCell(rows, "T9"), max: numberCell(rows, "X9") },
    },
    attributes: {
      agi: numberCell(rows, "C8"),
      for: numberCell(rows, "C10"),
      int: numberCell(rows, "C12"),
      pre: numberCell(rows, "C14"),
      vig: numberCell(rows, "C16"),
    },
    combat: {
      defense: cell(rows, "F16") || "—",
      dodge: cell(rows, "J16") || "—",
      block: cell(rows, "L16") || "—",
    },
    skills: skills.slice(0, 8),
    refreshedAt: Date.now(),
  };
}

function resolvedGid(link: SheetLink): string | undefined {
  if (link.gid) return link.gid;
  try {
    return extractGid(new URL(link.url));
  } catch {
    return undefined;
  }
}

function sheetUrl(link: SheetLink, output: string): string {
  const url = new URL(
    "https://docs.google.com/spreadsheets/d/" +
    encodeURIComponent(link.spreadsheetId) +
    "/gviz/tq"
  );
  url.searchParams.set("tqx", output);
  url.searchParams.set("headers", "0");
  url.searchParams.set("range", "A1:AH40");

  const gid = resolvedGid(link);
  if (gid) url.searchParams.set("gid", gid);
  else url.searchParams.set("sheet", DEFAULT_AGENT_TAB);

  return url.toString();
}

function csvUrl(link: SheetLink): string {
  return sheetUrl(link, "out:csv");
}

type GvizPayload = {
  status?: string;
  errors?: Array<{ reason?: string; message?: string; detailed_message?: string }>;
  table?: {
    rows?: Array<{ c?: Array<{ v?: unknown; f?: string } | null> | null } | null>;
  };
};

function rowsFromGviz(payload: GvizPayload): string[][] {
  if (payload.status && payload.status !== "ok") {
    const detail = payload.errors?.[0]?.detailed_message ||
      payload.errors?.[0]?.message ||
      payload.errors?.[0]?.reason ||
      "O Google Visualization rejeitou a consulta.";
    throw new Error(detail);
  }
  if (!payload.table || !Array.isArray(payload.table.rows)) {
    throw new Error("O Google não retornou a tabela da aba solicitada.");
  }

  return payload.table.rows.map((row) =>
    Array.from({ length: 34 }, (_, column) => {
      const value = row?.c?.[column];
      if (!value) return "";
      const display = value.f !== undefined && value.f !== null ? value.f : value.v;
      return display === undefined || display === null ? "" : String(display);
    })
  );
}

async function fetchGvizJsonp(link: SheetLink): Promise<string[][]> {
  return new Promise((resolve, reject) => {
    const callbackName = "__painelMestreGviz_" +
      makeId().replace(/[^a-zA-Z0-9_$]/g, "");
    const callbackHost = window as unknown as Record<string, unknown>;
    const script = document.createElement("script");
    let timeoutId = 0;

    const cleanup = () => {
      window.clearTimeout(timeoutId);
      script.remove();
      delete callbackHost[callbackName];
    };

    callbackHost[callbackName] = (payload: GvizPayload) => {
      cleanup();
      try {
        resolve(rowsFromGviz(payload));
      } catch (error) {
        reject(error);
      }
    };

    script.onerror = () => {
      cleanup();
      reject(new Error("O Google bloqueou a consulta alternativa da planilha."));
    };

    timeoutId = window.setTimeout(() => {
      cleanup();
      reject(new Error("Tempo esgotado ao consultar a planilha pelo Google Visualization."));
    }, 12000);

    script.src = sheetUrl(link, "out:json;responseHandler:" + callbackName);
    document.head.appendChild(script);
  });
}

async function fetchAgent(link: SheetLink): Promise<AgentSheet> {
  let csvFailure: unknown;

  try {
    const response = await fetch(csvUrl(link), { cache: "no-store" });
    if (!response.ok) {
      throw new Error("O Google Sheets respondeu com o erro HTTP " + response.status + ".");
    }

    const csv = await response.text();
    if (!csv || csv.includes("accounts.google.com") || csv.trimStart().startsWith("<!DOCTYPE")) {
      throw new Error("A planilha não está pública para leitura. Ative: Compartilhar → Acesso geral → Qualquer pessoa com o link → Leitor.");
    }

    return parseAgent(parseCsv(csv));
  } catch (error) {
    csvFailure = error;
  }

  try {
    // JSONP is a CORS-independent fallback for the Owlbear extension frame.
    return parseAgent(await fetchGvizJsonp(link));
  } catch (jsonError) {
    const first = csvFailure instanceof Error ? csvFailure.message : "falha na exportação CSV";
    const second = jsonError instanceof Error ? jsonError.message : "falha na consulta alternativa";
    throw new Error("Leitura CSV: " + first + " | Leitura alternativa: " + second);
  }
}

async function getStoredLinks(): Promise<SheetLink[]> {
  const metadata = await OBR.room.getMetadata();
  const stored = metadata[ROOM_KEY] as { sheets?: unknown } | undefined;
  if (!stored || !Array.isArray(stored.sheets)) return [];
  return stored.sheets.filter((item): item is SheetLink => {
    if (!item || typeof item !== "object") return false;
    const record = item as Partial<SheetLink>;
    return typeof record.id === "string" && typeof record.spreadsheetId === "string" && typeof record.url === "string";
  }).slice(0, MAX_SHEETS);
}

async function saveLinks(next: SheetLink[]): Promise<boolean> {
  if (isSaving) return false;
  const payload = JSON.stringify({ sheets: next });
  if (new Blob([payload]).size > 12_000) {
    showToast("Muitas fichas cadastradas para o limite de dados da sala.", "error");
    return false;
  }
  isSaving = true;
  try {
    await OBR.room.setMetadata({ [ROOM_KEY]: { sheets: next } });
    links = next;
    syncStateMap();
    render();
    return true;
  } catch (error) {
    showToast(error instanceof Error ? error.message : "Não foi possível salvar as fichas.", "error");
    return false;
  } finally {
    isSaving = false;
  }
}

function syncStateMap(): void {
  const next = new Map<string, SheetState>();
  for (const link of links) {
    next.set(link.id, states.get(link.id) ?? { link, loading: true });
    const current = next.get(link.id);
    if (current) current.link = link;
  }
  states = next;
  if (selectedId && !states.has(selectedId)) selectedId = null;
}

async function refreshOne(id: string, quiet = false): Promise<void> {
  const state = states.get(id);
  if (!state) return;
  state.loading = true;
  if (!quiet) render();
  try {
    const data = await fetchAgent(state.link);
    const current = states.get(id);
    if (current) {
      current.data = data;
      current.error = undefined;
      current.loading = false;
    }
  } catch (error) {
    const current = states.get(id);
    if (current) {
      current.error = error instanceof TypeError
        ? "Não foi possível acessar a planilha. Confira se ela está compartilhada como qualquer pessoa com o link pode visualizar."
        : error instanceof Error ? error.message : "Falha ao ler a planilha.";
      current.loading = false;
    }
  }
  render();
}

async function refreshAll(quiet = false): Promise<void> {
  await Promise.all([...states.keys()].map((id) => refreshOne(id, true)));
  if (!quiet) render();
}

function showToast(message: string, type: "success" | "error" = "success"): void {
  const toast = document.querySelector<HTMLDivElement>("#toast");
  if (!toast) return;
  toast.textContent = message;
  toast.dataset.type = type;
  toast.classList.add("visible");
  window.setTimeout(() => toast.classList.remove("visible"), 2800);
}

function resourceBar(label: string, resource: Resource, kind: string): string {
  const max = Math.max(resource.max, 0);
  const pct = max > 0 ? Math.max(0, Math.min(100, (resource.current / max) * 100)) : 0;
  return `
    <div class="resource ${kind}">
      <div class="resource-top"><span>${label}</span><strong>${displayNumber(resource.current)}<i>/</i>${displayNumber(resource.max)}</strong></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
    </div>`;
}

function badge(value: string): string {
  return value ? `<span class="tag">${escapeHtml(value)}</span>` : "";
}

function renderCard(state: SheetState): string {
  const data = state.data;
  const initials = data?.name?.trim().slice(0, 1).toLocaleUpperCase("pt-BR") || "?";
  const identity = data
    ? `<div class="card-heading"><h3>${escapeHtml(data.name)}</h3>${badge(data.nex)}</div>
       <div class="card-meta">${escapeHtml(data.className)} <span>·</span> ${escapeHtml(data.origin)}</div>`
    : `<div class="card-heading"><h3>${state.loading ? "Carregando agente…" : "Ficha não carregada"}</h3></div>
       <div class="card-meta">${escapeHtml(state.error || "Aguardando dados da planilha")}</div>`;
  const resources = data
    ? `<div class="card-resources">${resourceBar("PV", data.resources.hp, "hp")}${resourceBar("SAN", data.resources.san, "san")}${resourceBar("PE", data.resources.pe, "pe")}</div>`
    : "";
  const attributes: [string, number][] = data
    ? [["AGI", data.attributes.agi], ["FOR", data.attributes.for], ["INT", data.attributes.int], ["PRE", data.attributes.pre], ["VIG", data.attributes.vig]]
    : [];
  const attributesHtml = data
    ? `<div class="card-attributes">${attributes.map(([label, value]) => `<div class="card-attribute"><span>${label}</span><strong>${displayNumber(value)}</strong></div>`).join("")}</div>`
    : "";

  return `
    <article class="agent-card ${selectedId === state.link.id ? "selected" : ""}" data-open="${escapeHtml(state.link.id)}" tabindex="0" role="button" aria-label="Abrir ficha ${escapeHtml(data?.name || "do agente")}">
      <div class="avatar">${escapeHtml(initials)}</div>
      <div class="card-main">${identity}</div>
      ${resources}
      ${attributesHtml}
      <div class="card-actions">
        <button class="icon-button refresh-button" data-refresh="${escapeHtml(state.link.id)}" title="Atualizar ficha" aria-label="Atualizar ficha"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 8a6.1 6.1 0 0 0-10.6-2L4 7.5M4 4.5v3h3M4 12a6.1 6.1 0 0 0 10.6 2L16 12.5m0 3v-3h-3"/></svg></button>
        <button class="icon-button remove-button" data-remove="${escapeHtml(state.link.id)}" title="Remover ficha" aria-label="Remover ficha"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15"/></svg></button>
      </div>
    </article>`;
}

function renderDetail(state: SheetState): string {
  const data = state.data;
  if (!data) {
    return `<section class="detail-view"><button class="back-button" data-back><span>←</span> Voltar</button><div class="error-panel">${escapeHtml(state.error || "A ficha ainda está sendo carregada.")}</div></section>`;
  }
  const attributes: [string, number][] = [
    ["AGI", data.attributes.agi], ["FOR", data.attributes.for], ["INT", data.attributes.int], ["PRE", data.attributes.pre], ["VIG", data.attributes.vig],
  ];
  const skills = data.skills.map((skill) => `<div class="skill-row"><span>${escapeHtml(skill.name)}</span><strong>${displayNumber(skill.value)}</strong></div>`).join("");
  return `
    <section class="detail-view">
      <div class="detail-top"><button class="back-button" data-back><span>←</span> Fichas</button><button class="text-button" data-refresh="${escapeHtml(state.link.id)}">Atualizar agora</button></div>
      <div class="detail-identity">
        <div class="avatar large">${escapeHtml(data.name.trim().slice(0, 1).toLocaleUpperCase("pt-BR"))}</div>
        <div class="identity-copy"><h2>${escapeHtml(data.name)}</h2><div>${escapeHtml(data.className)}${data.path ? ` · ${escapeHtml(data.path)}` : ""}</div><div class="identity-sub">${escapeHtml(data.origin)}${data.rank ? ` · ${escapeHtml(data.rank)}` : ""}</div></div>
        <div class="nex-block"><strong>${escapeHtml(data.nex || "—")}</strong><span>NEX</span></div>
      </div>
      <div class="section-heading">RECURSOS</div>
      <div class="detail-resources">${resourceBar("PONTOS DE VIDA", data.resources.hp, "hp")}${resourceBar("SANIDADE", data.resources.san, "san")}${resourceBar("PONTOS DE ESFORÇO", data.resources.pe, "pe")}</div>
      <div class="detail-grid">
        <section class="detail-panel"><div class="section-heading">ATRIBUTOS</div><div class="attributes">${attributes.map(([name, value]) => `<div class="attribute"><span>${name}</span><strong>${displayNumber(value)}</strong></div>`).join("")}</div></section>
        <section class="detail-panel"><div class="section-heading">COMBATE</div><div class="combat-values"><div><span>Defesa</span><strong>${escapeHtml(data.combat.defense)}</strong></div><div><span>Esquiva</span><strong>${escapeHtml(data.combat.dodge)}</strong></div><div><span>Bloqueio</span><strong>${escapeHtml(data.combat.block)}</strong></div></div></section>
      </div>
      <section class="detail-panel skills-panel"><div class="section-heading">PERÍCIAS DESTACADAS</div>${skills || `<div class="muted-line">Nenhuma perícia preenchida.</div>`}</section>
      <div class="detail-footer"><span>PM ${escapeHtml(data.pm || "—")} · PP ${escapeHtml(data.pp || "—")}</span><span>Atualizada ${new Date(data.refreshedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span></div>
    </section>`;
}

function render(): void {
  if (!root) return;
  if (!isGM) {
    root.innerHTML = `<main class="restricted"><div class="restricted-mark">PM</div><h1>Painel de Mestre</h1><p>Este painel está disponível apenas para o mestre da sala.</p></main><div id="toast" class="toast" role="status"></div>`;
    return;
  }

  const active = selectedId ? states.get(selectedId) : undefined;
  const stateList = [...states.values()];
  const loadedCount = stateList.filter((item) => item.data).length;
  const failedCount = stateList.filter((item) => Boolean(item.error)).length;
  const loadingCount = stateList.filter((item) => item.loading).length;
  const syncLabel = failedCount
    ? (failedCount === 1 ? "1 ficha com erro" : failedCount + " fichas com erro")
    : loadingCount
      ? (loadingCount === 1 ? "1 ficha atualizando" : loadingCount + " fichas atualizando")
      : links.length
        ? loadedCount + "/" + links.length + " fichas sincronizadas"
        : "Nenhuma ficha cadastrada";
  const syncIndicator = failedCount ? "error" : loadingCount ? "loading" : "ok";
  const content = active ? renderDetail(active) : `
    <section class="list-view">
      ${formOpen ? `<form id="add-form" class="add-form"><label for="sheet-url">Link da planilha</label><div class="input-row"><input id="sheet-url" name="url" type="url" placeholder="https://docs.google.com/spreadsheets/d/…" autocomplete="url" required /><button class="primary-button" type="submit">Adicionar</button></div><p>A planilha precisa permitir leitura para qualquer pessoa com o link.</p><div id="form-error" class="form-error"></div></form>` : ""}
      ${links.length ? `<div class="list-heading"><span>AGENTES</span><span>${loadedCount}/${links.length} atualizadas</span></div><div class="agent-list">${links.map((link) => renderCard(states.get(link.id) ?? { link, loading: true })).join("")}</div>` : `<div class="empty-state"><div class="empty-symbol">＋</div><h2>Nenhuma ficha adicionada</h2><p>Adicione o link da planilha de um agente para começar.</p><button class="primary-button" data-add-first>Adicionar primeira ficha</button></div>`}
    </section>`;

  root.innerHTML = `
    <main class="shell">
      <header class="app-header">
        <div class="brand-mark">PM</div>
        <div class="brand-copy"><h1>Painel de Mestre</h1><span>ÊXODO · FICHAS DE AGENTE</span></div>
        <div class="header-actions">${!active && links.length ? `<button class="icon-button header-refresh" data-refresh-all title="Atualizar todas" aria-label="Atualizar todas"><svg viewBox="0 0 20 20"><path d="M16 8a6.1 6.1 0 0 0-10.6-2L4 7.5M4 4.5v3h3M4 12a6.1 6.1 0 0 0 10.6 2L16 12.5m0 3v-3h-3"/></svg></button>` : ""}${!active ? `<button class="primary-button add-button" data-add>＋ <span>Adicionar</span></button>` : ""}</div>
      </header>
      <div class="content">${content}</div>
      <footer class="app-footer"><span class="live-dot ${syncIndicator}"></span><span>${syncLabel}</span><span class="footer-count">${links.length} ${links.length === 1 ? "ficha" : "fichas"}</span></footer>
    </main>
    <div id="toast" class="toast" role="status"></div>`;

  bindEvents();
}

function bindEvents(): void {
  root?.querySelectorAll<HTMLElement>("[data-open]").forEach((card) => {
    const open = () => {
      selectedId = card.dataset.open ?? null;
      render();
    };
    card.addEventListener("click", (event) => {
      if ((event.target as HTMLElement).closest("button")) return;
      open();
    });
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        open();
      }
    });
  });
  root?.querySelectorAll<HTMLButtonElement>("[data-add]").forEach((button) => button.addEventListener("click", () => { formOpen = !formOpen; render(); root?.querySelector<HTMLInputElement>("#sheet-url")?.focus(); }));
  root?.querySelectorAll<HTMLButtonElement>("[data-add-first]").forEach((button) => button.addEventListener("click", () => { formOpen = true; render(); root?.querySelector<HTMLInputElement>("#sheet-url")?.focus(); }));
  root?.querySelectorAll<HTMLButtonElement>("[data-back]").forEach((button) => button.addEventListener("click", () => { selectedId = null; render(); }));
  root?.querySelectorAll<HTMLButtonElement>("[data-refresh]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const id = button.dataset.refresh;
    if (id) void refreshOne(id);
  }));
  root?.querySelector<HTMLButtonElement>("[data-refresh-all]")?.addEventListener("click", () => void refreshAll());
  root?.querySelectorAll<HTMLButtonElement>("[data-remove]").forEach((button) => button.addEventListener("click", async (event) => {
    event.stopPropagation();
    const id = button.dataset.remove;
    if (!id) return;
    const saved = await saveLinks(links.filter((link) => link.id !== id));
    if (saved) showToast("Ficha removida.");
  }));
  root?.querySelector<HTMLFormElement>("#add-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = root?.querySelector<HTMLInputElement>("#sheet-url");
    const errorBox = root?.querySelector<HTMLDivElement>("#form-error");
    if (!input) return;
    try {
      if (links.length >= MAX_SHEETS) throw new Error(`O limite é de ${MAX_SHEETS} fichas por sala.`);
      const link = parseSheetLink(input.value);
      if (links.some((item) => item.spreadsheetId === link.spreadsheetId && item.gid === link.gid)) {
        throw new Error("Essa planilha já foi adicionada.");
      }
      const next = [...links, link];
      const saved = await saveLinks(next);
      if (!saved) return;
      formOpen = false;
      render();
      await refreshOne(link.id);
      if (!states.get(link.id)?.error) showToast("Ficha adicionada.");
    } catch (error) {
      if (errorBox) errorBox.textContent = error instanceof Error ? error.message : "Não foi possível adicionar a ficha.";
    }
  });
}

async function init(): Promise<void> {
  await OBR.action.setWidth(720);
  await OBR.action.setHeight(760);
  isGM = (await OBR.player.getRole()) === "GM";
  if (!isGM) {
    render();
    return;
  }

  links = await getStoredLinks();
  syncStateMap();
  render();
  unsubMetadata = OBR.room.onMetadataChange((metadata: Record<string, unknown>) => {
    const value = metadata[ROOM_KEY] as { sheets?: SheetLink[] } | undefined;
    const next = Array.isArray(value?.sheets) ? value.sheets.slice(0, MAX_SHEETS) : [];
    const changed = JSON.stringify(next) !== JSON.stringify(links);
    if (changed) {
      links = next;
      syncStateMap();
      render();
      void refreshAll(true);
    }
  });
  await refreshAll(true);
  refreshTimer = window.setInterval(() => {
    if (!document.hidden) void refreshAll(true);
  }, REFRESH_INTERVAL);
}

window.addEventListener("beforeunload", () => {
  if (refreshTimer) window.clearInterval(refreshTimer);
  unsubMetadata?.();
});

OBR.onReady(() => {
  void init().catch((error: unknown) => {
    root.innerHTML = `<main class="fatal"><h1>Painel de Mestre</h1><p>${escapeHtml(error instanceof Error ? error.message : "Não foi possível iniciar a extensão.")}</p></main>`;
  });
});
