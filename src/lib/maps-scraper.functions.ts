import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const workspaceInput = z.object({ workspaceId: z.string().uuid() });
const startInput = workspaceInput.extend({
  keyword: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(120),
  depth: z.union([z.literal(5), z.literal(10)]).default(5),
});
const jobInput = workspaceInput.extend({ jobId: z.string().uuid() });

const BRAZIL_DDDS = new Set([
  "11", "12", "13", "14", "15", "16", "17", "18", "19", "21", "22", "24", "27", "28",
  "31", "32", "33", "34", "35", "37", "38", "41", "42", "43", "44", "45", "46", "47", "48", "49",
  "51", "53", "54", "55", "61", "62", "63", "64", "65", "66", "67", "68", "69", "71", "73", "74",
  "75", "77", "79", "81", "82", "83", "84", "85", "86", "87", "88", "89", "91", "92", "93", "94",
  "95", "96", "97", "98", "99",
]);

export type MapsBusiness = {
  name: string;
  phone: string;
  address: string;
  category: string;
  rating: string;
  reviews_count: string;
  website: string;
  working_hours: string;
  email: string;
};

let lastGeocodeAt = 0;
let geocodeQueue = Promise.resolve();

function scraperUrls() {
  const configured = process.env["MAPS_SCRAPER_URL"] || process.env["SCRAPER_BASE_URL"];
  return (configured ? [configured] : ["http://host.docker.internal:8083", "http://127.0.0.1:8083"])
    .map((url) => url.replace(/\/$/, ""));
}

function scraperHeaders(json = false) {
  const headers: Record<string, string> = { Accept: "application/json,text/csv;q=0.9,*/*;q=0.8" };
  if (json) headers["Content-Type"] = "application/json";
  const key = process.env["SCRAPER_API_KEY"];
  if (key) headers["X-API-Key"] = key;
  return headers;
}

async function assertWorkspaceMember(supabase: any, workspaceId: string) {
  const { data, error } = await supabase.rpc("is_workspace_member", { _workspace_id: workspaceId });
  if (error || !data) throw new Error("Sem acesso a este workspace.");
}

async function assertJobWorkspace(supabase: any, workspaceId: string, jobId: string) {
  const { data, error } = await supabase.from("templates").select("id")
    .eq("workspace_id", workspaceId).eq("category", "maps_job").eq("name", `maps-job:${jobId}`).maybeSingle();
  if (error || !data) throw new Error("Esta busca não pertence a este workspace ou já expirou.");
  return data.id as string;
}

async function scraperRequest(path: string, init?: RequestInit) {
  let response: Response | null = null;
  for (const base of scraperUrls()) {
    try {
      const headers = new Headers(scraperHeaders(Boolean(init?.body)));
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      response = await fetch(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(8_000) });
      break;
    } catch { /* try the host and loopback defaults */ }
  }
  if (!response) throw new Error("Não consegui acessar o scraper local. Confira se ele está ativo em http://localhost:8083 e se MAPS_SCRAPER_URL aponta para ele.");
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 400);
    throw new Error(`O scraper respondeu HTTP ${response.status}${detail ? `: ${detail}` : "."}`);
  }
  return response;
}

async function geocode(city: string): Promise<{ lat: string; lon: string }> {
  let resolveResult!: (result: { lat: string; lon: string }) => void;
  let rejectResult!: (error: unknown) => void;
  const result = new Promise<{ lat: string; lon: string }>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
  geocodeQueue = geocodeQueue.then(async () => {
    try {
      const delay = Math.max(0, 1100 - (Date.now() - lastGeocodeAt));
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const query = new URLSearchParams({ format: "jsonv2", limit: "1", q: `${city}, Brasil` });
      const response = await fetch(`https://nominatim.openstreetmap.org/search?${query}`, {
        headers: { "User-Agent": "ZapPilot/1.0 (https://github.com/ecredicap-glitch/funnel-flock-sales-hub)", Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      lastGeocodeAt = Date.now();
      if (!response.ok) throw new Error("O serviço de localização não respondeu.");
      const hits = await response.json() as { lat?: string; lon?: string }[];
      if (!hits[0]?.lat || !hits[0]?.lon) throw new Error("Não localizei essa cidade. Informe cidade e estado, por exemplo: Campinas, SP.");
      resolveResult({ lat: hits[0].lat, lon: hits[0].lon });
    } catch (error) { rejectResult(error); }
  });
  return result;
}

function csvRows(source: string): Record<string, string>[] {
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(cell); records.push(row); row = []; cell = "";
    } else cell += char;
  }
  if (cell.length || row.length) { row.push(cell); records.push(row); }
  const headers = (records.shift() ?? []).map((value, index) => (index === 0 ? value.replace(/^\uFEFF/, "") : value).trim());
  return records.filter((values) => values.some(Boolean)).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

function validBrazilPhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) digits = digits.slice(2);
  if ((digits.length !== 10 && digits.length !== 11) || !BRAZIL_DDDS.has(digits.slice(0, 2))) return "";
  return `+55${digits}`;
}

function normalizeBusinesses(source: string): MapsBusiness[] {
  return csvRows(source).map((row) => {
    const ratingRaw = (row["review_rating"] || row["rating"] || "").replace(",", ".");
    const ratingValue = Number(ratingRaw);
    const email = (row["emails"] || row["email"] || "").split(/[;,\s]+/).find((part) => part.includes("@")) ?? "";
    return {
      name: (row["title"] || row["name"] || "").trim(),
      phone: validBrazilPhone(row["phone"] || ""),
      address: (row["address"] || "").trim(),
      category: (row["category"] || row["subtype"] || "").trim(),
      rating: ratingRaw && Number.isFinite(ratingValue) && ratingValue >= 0 && ratingValue <= 5 ? String(ratingValue) : "",
      reviews_count: (row["review_count"] || row["reviews_count"] || "").replace(/\D/g, ""),
      website: (row["website"] || "").trim(),
      working_hours: (row["working_hours"] || row["open_hours"] || row["opening_hours"] || "").trim(),
      email,
    };
  });
}

export const checkMapsScraper = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => workspaceInput.parse(input))
  .handler(async ({ data, context }) => {
    await assertWorkspaceMember(context.supabase, data.workspaceId);
    await scraperRequest("/api/v1/jobs");
    return { available: true };
  });

export const startMapsScrape = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => startInput.parse(input))
  .handler(async ({ data, context }) => {
    await assertWorkspaceMember(context.supabase, data.workspaceId);
    const coords = await geocode(data.city);
    const activeResponse = await scraperRequest("/api/v1/jobs");
    const activePayload = await activeResponse.json() as unknown;
    const activeJobs = Array.isArray(activePayload) ? activePayload : [];
    if (activeJobs.some((value) => ["working", "running", "queued", "pending"].includes(String((value as Record<string, unknown>)?.["Status"] ?? (value as Record<string, unknown>)?.["status"] ?? "").toLowerCase()))) {
      throw new Error("Já existe uma busca em andamento no scraper. Aguarde ela terminar antes de iniciar outra.");
    }
    const response = await scraperRequest("/api/v1/jobs", {
      method: "POST",
      body: JSON.stringify({
        name: `zappilot-${data.workspaceId.slice(0, 8)}`,
        keywords: [data.keyword.toLocaleLowerCase().includes(data.city.toLocaleLowerCase()) ? data.keyword : `${data.keyword} em ${data.city}`], lang: "pt", zoom: 15,
        lat: coords.lat, lon: coords.lon, fast_mode: false, radius: 10000,
        depth: data.depth, email: false, max_time: 600,
      }),
    });
    const job = await response.json() as { id?: string };
    if (!job.id) throw new Error("O scraper não retornou o identificador da busca.");
    const { error: trackError } = await context.supabase.from("templates").insert({
      workspace_id: data.workspaceId,
      name: `maps-job:${job.id}`,
      category: "maps_job",
      body: "Referência temporária de busca do Google Maps.",
      created_by: context.userId,
    });
    if (trackError) {
      await scraperRequest(`/api/v1/jobs/${encodeURIComponent(job.id)}`, { method: "DELETE" }).catch(() => null);
      throw new Error("Não foi possível registrar esta busca no workspace; verifique se a tabela de templates está acessível.");
    }
    return { jobId: job.id };
  });

export const getMapsScrapeStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => jobInput.parse(input))
  .handler(async ({ data, context }) => {
    await assertWorkspaceMember(context.supabase, data.workspaceId);
    await assertJobWorkspace(context.supabase, data.workspaceId, data.jobId);
    const response = await scraperRequest(`/api/v1/jobs/${encodeURIComponent(data.jobId)}`);
    const job = await response.json() as { Status?: string; status?: string; Error?: string; error?: string };
    return { status: job.Status ?? job.status ?? "unknown", error: job.Error ?? job.error ?? "" };
  });

export const getMapsScrapeResults = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => jobInput.parse(input))
  .handler(async ({ data, context }) => {
    await assertWorkspaceMember(context.supabase, data.workspaceId);
    const trackingId = await assertJobWorkspace(context.supabase, data.workspaceId, data.jobId);
    const response = await scraperRequest(`/api/v1/jobs/${encodeURIComponent(data.jobId)}/download`, { headers: { Accept: "text/csv" } });
    const csv = await response.text();
    if (csv.length > 8_000_000) throw new Error("A busca excedeu o limite de 8 MB para prévia no ZapPilot. Reduza a profundidade e refaça.");
    const businesses = normalizeBusinesses(csv).slice(0, 2000);
    await context.supabase.from("templates").delete().eq("workspace_id", data.workspaceId).eq("id", trackingId);
    return { businesses };
  });
