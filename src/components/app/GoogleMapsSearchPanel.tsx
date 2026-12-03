import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Check, CircleAlert, Loader2, MapPin, Search, Wifi, WifiOff } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { checkMapsScraper, getMapsScrapeResults, getMapsScrapeStatus, startMapsScrape, type MapsBusiness } from "@/lib/maps-scraper.functions";
import { cleanContactName } from "@/lib/contact-name";
import { normalizePhone } from "@/lib/phone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

type ExistingContact = {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  city: string | null;
  tags: string[];
  custom_fields: unknown;
  opt_in: boolean;
  opt_in_source: string | null;
  opt_in_at: string | null;
  status: "active" | "unsubscribed" | "blocked";
  status_reason: string | null;
  created_by: string | null;
};

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function phone(business: MapsBusiness) {
  return normalizePhone(business.phone);
}

export function GoogleMapsSearchPanel({ workspaceId, userId, onImported }: {
  workspaceId: string;
  userId: string;
  onImported: () => void;
}) {
  const qc = useQueryClient();
  const checkScraper = useServerFn(checkMapsScraper);
  const startScrape = useServerFn(startMapsScrape);
  const getStatus = useServerFn(getMapsScrapeStatus);
  const getResults = useServerFn(getMapsScrapeResults);
  const [keyword, setKeyword] = useState("");
  const [city, setCity] = useState("");
  const [depth, setDepth] = useState<5 | 10>(5);
  const [jobId, setJobId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [listName, setListName] = useState("");
  const [auditTag, setAuditTag] = useState(false);
  const [busy, setBusy] = useState(false);

  const connection = useQuery({
    queryKey: ["maps-scraper-health", workspaceId],
    queryFn: () => checkScraper({ data: { workspaceId } }),
    retry: false,
    refetchInterval: 30_000,
  });
  const jobStatus = useQuery({
    queryKey: ["maps-scrape-job", workspaceId, jobId],
    queryFn: () => getStatus({ data: { workspaceId, jobId: jobId! } }),
    enabled: Boolean(jobId),
    retry: 2,
    refetchInterval: (query) => {
      const status = String(query.state.data?.status ?? "").toLowerCase();
      return status === "ok" || status === "failed" ? false : 5_000;
    },
  });
  const results = useQuery({
    queryKey: ["maps-scrape-results", workspaceId, jobId],
    queryFn: () => getResults({ data: { workspaceId, jobId: jobId! } }),
    enabled: Boolean(jobId && String(jobStatus.data?.status).toLowerCase() === "ok"),
    retry: 1,
  });
  const businesses = results.data?.businesses ?? [];
  const validBusinesses = useMemo(() => businesses.filter((row) => phone(row)), [businesses]);

  useEffect(() => {
    if (!results.data || !jobId) return;
    setSelected(new Set(validBusinesses.map((row) => phone(row)!).filter(Boolean)));
    setListName(`Google Maps — ${keyword.trim()} — ${city.trim()}`.slice(0, 100));
  }, [results.data, validBusinesses, jobId, keyword, city]);

  async function searchMaps(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!keyword.trim() || !city.trim()) return;
    setJobId(null); setSelected(new Set());
    try {
      const job = await startScrape({ data: { workspaceId, keyword: keyword.trim(), city: city.trim(), depth } });
      setJobId(job.jobId);
      toast.success("Busca criada no scraper. Vou atualizar o andamento automaticamente.");
    } catch (error) {
      toast.error("Não foi possível iniciar a busca", { description: (error as Error).message });
    }
  }

  function toggle(phoneKey: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(phoneKey); else next.delete(phoneKey);
      return next;
    });
  }

  async function importSelected() {
    const uniqueRows = new Map<string, MapsBusiness>();
    for (const row of validBusinesses) {
      const key = phone(row);
      if (key && selected.has(key) && !uniqueRows.has(key)) uniqueRows.set(key, row);
    }
    const rows = [...uniqueRows.values()];
    if (!rows.length) { toast.error("Selecione ao menos uma empresa com telefone válido."); return; }
    if (!listName.trim()) { toast.error("Informe o nome da lista."); return; }
    setBusy(true);
    try {
      const phones = rows.map((row) => phone(row)!);
      const existingByPhone = new Map<string, ExistingContact>();
      for (let i = 0; i < phones.length; i += 150) {
        const { data, error } = await supabase.from("contacts")
          .select("id,phone,name,email,city,tags,custom_fields,opt_in,opt_in_source,opt_in_at,status,status_reason,created_by")
          .eq("workspace_id", workspaceId).in("phone", phones.slice(i, i + 150));
        if (error) throw error;
        for (const contact of data ?? []) existingByPhone.set(contact.phone, contact as ExistingContact);
      }

      const rowsToSave = rows.map((business) => {
        const normalizedPhone = phone(business)!;
        const existing = existingByPhone.get(normalizedPhone);
        const fields = obj(existing?.custom_fields);
        const tags = [...new Set([...(existing?.tags ?? []), "Google Maps", ...(auditTag ? ["Auditoria"] : [])])];
        const mapsFields = Object.fromEntries(Object.entries({
          address: business.address,
          category: business.category,
          rating: business.rating,
          reviews_count: business.reviews_count,
          website: business.website,
          working_hours: business.working_hours,
        }).filter(([, value]) => Boolean(value))) as Record<string, string>;
        const customFields = {
          ...fields,
          ...mapsFields,
          maps_source: "google_maps_scraper_kit",
        };
        return {
          ...(existing ? { id: existing.id } : {}),
          workspace_id: workspaceId,
          phone: normalizedPhone,
          name: cleanContactName(business.name) || existing?.name || null,
          email: business.email || existing?.email || null,
          city: existing?.city || city.trim(),
          tags,
          custom_fields: customFields,
          // Maps data is not proof of WhatsApp consent: new contacts stay opt-out.
          opt_in: existing?.opt_in ?? false,
          opt_in_source: existing?.opt_in_source ?? null,
          opt_in_at: existing?.opt_in_at ?? null,
          status: existing?.status ?? "active",
          status_reason: existing?.status_reason ?? null,
          created_by: existing?.created_by ?? userId,
        };
      });
      const ids: string[] = [];
      for (let i = 0; i < rowsToSave.length; i += 300) {
        const { data, error } = await supabase.from("contacts")
          .upsert(rowsToSave.slice(i, i + 300) as never, { onConflict: "workspace_id,phone" }).select("id");
        if (error) throw error;
        ids.push(...(data ?? []).map((contact) => contact.id));
      }

      const { data: list, error: listError } = await supabase.from("contact_lists")
        .insert({ workspace_id: workspaceId, name: listName.trim(), description: `Importada do Google Maps · ${new Date().toLocaleDateString("pt-BR")}` })
        .select("id").single();
      if (listError) throw listError;
      for (let i = 0; i < ids.length; i += 500) {
        const { error } = await supabase.from("contact_list_members").upsert(
          ids.slice(i, i + 500).map((contact_id) => ({ workspace_id: workspaceId, list_id: list.id, contact_id })),
          { ignoreDuplicates: true },
        );
        if (error) throw error;
      }
      toast.success(`${ids.length} empresas adicionadas`, { description: `Lista “${listName.trim()}” criada. Novos contatos permanecem sem opt-in até você registrar a autorização.` });
      await qc.invalidateQueries({ queryKey: ["contacts", workspaceId] });
      await qc.invalidateQueries({ queryKey: ["contact_lists", workspaceId] });
      onImported();
    } catch (error) {
      toast.error("Falha ao importar empresas", { description: (error as Error).message });
    } finally { setBusy(false); }
  }

  const active = ["working", "running", "queued", "pending"].includes(String(jobStatus.data?.status ?? "").toLowerCase());

  return (
    <section className="glass space-y-5 rounded-3xl p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><MapPin className="size-5 text-primary" /> Buscar empresas no Google Maps</h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">Pesquise, revise os resultados e importe direto para uma lista do ZapPilot.</p>
        </div>
        <Badge variant={connection.isSuccess ? "default" : "outline"} className="gap-1.5">
          {connection.isSuccess ? <Wifi className="size-3.5" /> : <WifiOff className="size-3.5" />}
          {connection.isSuccess ? "Scraper conectado" : connection.isLoading ? "Conectando…" : "Scraper indisponível"}
        </Badge>
      </div>

      {connection.isError && <Alert variant="destructive"><CircleAlert className="size-4" /><AlertTitle>Não encontrei o scraper</AlertTitle><AlertDescription>{(connection.error as Error)?.message ?? "Inicie o container do Google Maps Scraper Kit em localhost:8080."}</AlertDescription></Alert>}

      <form onSubmit={searchMaps} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
        <div className="space-y-2"><Label htmlFor="maps-keyword">Nicho / busca</Label><Input id="maps-keyword" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="Ex.: clínicas odontológicas" required maxLength={120} /></div>
        <div className="space-y-2"><Label htmlFor="maps-city">Cidade e estado</Label><Input id="maps-city" value={city} onChange={(e) => setCity(e.target.value)} placeholder="Ex.: Campinas, SP" required maxLength={120} /></div>
        <div className="space-y-2"><Label htmlFor="maps-depth">Profundidade</Label><select id="maps-depth" className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={depth} onChange={(e) => setDepth(Number(e.target.value) as 5 | 10)}><option value={5}>5 — recomendada</option><option value={10}>10 — maior busca</option></select></div>
        <Button type="submit" disabled={connection.isLoading || !connection.isSuccess || active || !keyword.trim() || !city.trim()}><Search className="mr-2 size-4" /> Buscar</Button>
      </form>

      {jobId && <div className="rounded-2xl border border-border/60 bg-background/50 p-4 text-sm">
        <div className="flex items-center gap-2 font-medium">{active || jobStatus.isLoading ? <Loader2 className="size-4 animate-spin text-primary" /> : jobStatus.data?.status === "ok" ? <Check className="size-4 text-emerald-500" /> : <CircleAlert className="size-4 text-destructive" />}<span>Busca {String(jobStatus.data?.status ?? "iniciando")}</span></div>
        {jobStatus.data?.error && <p className="mt-2 text-destructive">{jobStatus.data.error}</p>}
        {jobStatus.isError && <p className="mt-2 text-destructive">{(jobStatus.error as Error)?.message ?? "Falha ao consultar o job."}</p>}
        {results.isLoading && <p className="mt-2 text-muted-foreground">Preparando prévia…</p>}
      </div>}

      {results.error && <Alert variant="destructive"><CircleAlert className="size-4" /><AlertTitle>Não consegui carregar os resultados</AlertTitle><AlertDescription>{(results.error as Error).message}</AlertDescription></Alert>}
      {results.data && <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="font-semibold">{businesses.length} resultados</h3><p className="text-xs text-muted-foreground">{validBusinesses.length} com telefone brasileiro válido; os demais não podem virar contatos do ZapPilot.</p></div>
          <Button type="button" variant="outline" size="sm" onClick={() => setSelected(selected.size === validBusinesses.length ? new Set() : new Set(validBusinesses.map((row) => phone(row)!).filter(Boolean)))}>{selected.size === validBusinesses.length ? "Limpar seleção" : "Selecionar válidas"}</Button>
        </div>
        <div className="max-h-[430px] overflow-auto rounded-xl border border-border/60">
          <table className="w-full min-w-[900px] text-left text-xs">
            <thead className="sticky top-0 z-10 bg-muted text-muted-foreground"><tr><th className="p-3">Importar</th><th className="p-3">Empresa</th><th className="p-3">Telefone</th><th className="p-3">Categoria</th><th className="p-3">Nota</th><th className="p-3">Avaliações</th><th className="p-3">Endereço / Site</th></tr></thead>
            <tbody>{businesses.map((business, index) => {
              const key = phone(business);
              return <tr key={`${key || business.name}-${index}`} className="border-t border-border/50 align-top">
                <td className="p-3"><Checkbox disabled={!key} checked={key ? selected.has(key) : false} onCheckedChange={(checked) => key && toggle(key, checked === true)} aria-label={`Selecionar ${business.name}`} /></td>
                <td className="p-3 font-medium">{business.name || "Sem nome"}</td><td className="p-3 font-mono">{business.phone || "—"}</td><td className="p-3">{business.category || "—"}</td>
                <td className="p-3">{business.rating || "—"}</td><td className="p-3">{business.reviews_count || "—"}</td>
                <td className="max-w-[280px] whitespace-normal p-3">{business.address || "—"}{business.website && <a className="mt-1 block text-primary underline" href={business.website} target="_blank" rel="noreferrer">{business.website}</a>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div className="grid gap-3 rounded-2xl bg-muted/25 p-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-3">
            <div className="space-y-2"><Label htmlFor="maps-list-name">Nome da nova lista</Label><Input id="maps-list-name" value={listName} onChange={(e) => setListName(e.target.value)} maxLength={100} /></div>
            <label className="flex items-start gap-2 text-sm"><Checkbox checked={auditTag} onCheckedChange={(value) => setAuditTag(value === true)} />Adicionar a tag Auditoria</label>
            <p className="text-xs text-muted-foreground">Importar salva os dados do Maps nos campos personalizados. Novos contatos ficam sem opt-in e não entram em campanhas até a autorização ser registrada.</p>
          </div>
          <Button type="button" disabled={busy || !selected.size || !listName.trim()} onClick={importSelected}>{busy ? <><Loader2 className="mr-2 size-4 animate-spin" /> Importando…</> : `Importar ${selected.size} selecionadas`}</Button>
        </div>
      </div>}
    </section>
  );
}
