import { useState } from "react";
import * as XLSX from "xlsx";
import { toast } from "sonner";
import { Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { normalizePhone } from "@/lib/phone";
import { cleanContactName } from "@/lib/contact-name";
import { isBusinessSheet } from "@/lib/audit";
import { guessImportField, importTags, importConsent } from "@/lib/business-import";
import { InfoTip, DisabledReason } from "@/components/app/InfoTip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";

const FIELDS = [
  { key: "phone", label: "Telefone *" },
  { key: "name", label: "Nome" },
  { key: "email", label: "E-mail" },
  { key: "city", label: "Cidade" },
  { key: "tags", label: "Tags (separadas por vírgula)" },
  { key: "address", label: "Endereço (campo personalizado)" },
  { key: "category", label: "Categoria (campo personalizado)" },
  { key: "rating", label: "Nota (campo personalizado)" },
  { key: "reviews_count", label: "Avaliações (campo personalizado)" },
  { key: "website", label: "Site (campo personalizado)" },
  { key: "working_hours", label: "Horário (campo personalizado)" },
] as const;
type FieldKey = (typeof FIELDS)[number]["key"];
const NONE = "__none";

function emptyMap(): Record<FieldKey, string> {
  return Object.fromEntries(FIELDS.map(({ key }) => [key, NONE])) as Record<FieldKey, string>;
}
export function ImportContactsDialog({ workspaceId, userId, lists, onDone }: {
  workspaceId: string; userId: string; lists: { id: string; name: string }[]; onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [map, setMap] = useState<Record<FieldKey, string>>(emptyMap);
  const [source, setSource] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [auditList, setAuditList] = useState(false);
  const [listId, setListId] = useState(NONE);
  const [busy, setBusy] = useState(false);
  const businessSheet = isBusinessSheet(headers);

  async function onFile(f: File) {
    try {
    const wb = XLSX.read(await f.arrayBuffer());
    const sheet = wb.Sheets[wb.SheetNames[0] ?? ""];
    if (!sheet) { toast.error("A planilha não possui uma aba válida."); return; }
    const data = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
    const hs = Object.keys(data[0] ?? {});
    setRows(data); setHeaders(hs);
    const m = emptyMap();
    hs.forEach((h) => { const g = guessImportField(h); if (g && m[g] === NONE) m[g] = h; });
    setMap(m);
    setConfirmed(false); setSource("");
    } catch { toast.error("Não foi possível ler esta planilha."); }
  }

  const preview = (() => {
    if (map.phone === NONE) return null;
    const seen = new Set<string>(); let invalid = 0, dup = 0;
    const valid: Record<string, unknown>[] = [];
    for (const r of rows) {
      const p = normalizePhone(r[map.phone]);
      if (!p) { invalid++; continue; }
      if (seen.has(p)) { dup++; continue; }
      seen.add(p);
      const get = (k: FieldKey) => (map[k] === NONE ? null : String(r[map[k]] ?? "").trim() || null);

      // Preserva colunas extras e grava os campos do scraper com chaves canônicas.
      const custom_fields: Record<string, string> = {};
      for (const [colName, val] of Object.entries(r)) {
        const strVal = String(val ?? "").trim();
        if (!strVal) continue;
        if (Object.values(map).includes(colName)) continue;
        custom_fields[colName] = strVal;
      }
      for (const key of ["address", "category", "rating", "reviews_count", "website", "working_hours"] as const) {
        const column = map[key];
        if (column !== NONE) {
          const value = String(r[column] ?? "").trim();
          if (value) custom_fields[key] = value;
        }
      }

      const tags = importTags(headers, (get("tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean));
      if (auditList && !tags.some((tag) => tag.toLocaleLowerCase() === "auditoria")) tags.push("Auditoria");

      valid.push({
        workspace_id: workspaceId,
        phone: p,
        name: cleanContactName(get("name")),
        email: get("email"),
        city: get("city"),
        tags,
        custom_fields,
        ...importConsent(confirmed, source, new Date().toISOString()),
        created_by: userId,
      });
    }
    return { valid, invalid, dup };
  })();

  async function submit() {
    if (!preview || (!businessSheet && (!confirmed || !source.trim())) || (confirmed && !source.trim())) return;
    setBusy(true);
    try {
      const ids: string[] = [];
      for (let i = 0; i < preview.valid.length; i += 500) {
        const { data, error } = await supabase.from("contacts")
          .upsert(preview.valid.slice(i, i + 500) as never, { onConflict: "workspace_id,phone", ignoreDuplicates: businessSheet }).select("id");
        if (error) throw error;
        ids.push(...(data ?? []).map((d) => d.id));
      }
      if (listId !== NONE && ids.length) {
        const { error } = await supabase.from("contact_list_members").upsert(
          ids.map((contact_id) => ({ contact_id, list_id: listId, workspace_id: workspaceId })), { ignoreDuplicates: true });
        if (error) throw error;
      }
      toast.success(`${ids.length} contatos importados`, { description: `${preview.invalid} inválidos e ${preview.dup} duplicados na planilha ignorados.${businessSheet ? " Contatos já cadastrados foram preservados." : ""}` });
      setOpen(false); setRows([]); setHeaders([]); setConfirmed(false); setSource("");
      setAuditList(false); setMap(emptyMap()); setListId(NONE);
      onDone();
    } catch (e) {
      toast.error("Falha na importação", { description: (e as Error).message });
    } finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><Upload className="mr-2 h-4 w-4" />Importar planilha</Button></DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Importar contatos</DialogTitle>
          <DialogDescription>CSV ou XLSX. Telefones viram 55 + DDD + número; inválidos e duplicados são descartados.</DialogDescription>
        </DialogHeader>
        <Input type="file" accept=".csv,.xlsx,.xls" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        {headers.length > 0 && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{rows.length} linhas encontradas. Relacione as colunas:</p>
            {businessSheet && <p className="flex items-center gap-2 text-sm font-semibold text-primary">Empresas / Google Maps detectado<InfoTip>Nome, endereço, site, nota e demais colunas ficam na ficha do contato. Telefone público não comprova consentimento; sem autorização, o contato não entra em campanhas. Contatos já existentes não serão alterados.</InfoTip></p>}
            {FIELDS.map((f) => (
              <div key={f.key} className="grid grid-cols-2 items-center gap-2">
                <Label>{f.label}</Label>
                <Select value={map[f.key]} onValueChange={(v) => setMap({ ...map, [f.key]: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>— ignorar —</SelectItem>
                    {headers.map((h) => <SelectItem key={h} value={h}>{h}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            ))}
            <div className="grid grid-cols-2 items-center gap-2">
              <Label>Adicionar à lista</Label>
              <Select value={listId} onValueChange={setListId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Nenhuma</SelectItem>
                  {lists.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Origem do consentimento (opt-in) {businessSheet && !confirmed ? "" : "*"}</Label>
              <Input placeholder="Ex.: formulário do site, atendimento na loja" value={source} onChange={(e) => setSource(e.target.value)} />
            </div>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={auditList} onCheckedChange={(v) => setAuditList(v === true)} />
              Lista para Auditoria / Cliente Oculto (adiciona a tag Auditoria)
            </label>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} />
              Confirmo que todos esses contatos autorizaram receber mensagens (LGPD).
            </label>
            {preview && (
              <p className="rounded-xl bg-muted p-3 text-sm">
                <b>{preview.valid.length}</b> válidos · {preview.invalid} inválidos · {preview.dup} duplicados
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <DisabledReason reason={busy ? "Importação em andamento." : !preview?.valid.length ? "Escolha a planilha e relacione a coluna de telefone." : (!businessSheet && !confirmed) ? "Confirme a autorização dos contatos." : ((confirmed || !businessSheet) && !source.trim()) ? "Informe a origem do consentimento." : null}><Button disabled={busy || !preview?.valid.length || (!businessSheet && !confirmed) || ((confirmed || !businessSheet) && !source.trim())} onClick={submit}>
            {busy ? "Importando…" : "Importar"}
          </Button></DisabledReason>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
