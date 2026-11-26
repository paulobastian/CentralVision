import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Radar } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { Badge, Button, Checkbox, Dialog, EmptyState, ErrorBox, Field, Input, Spinner, Table } from "../../components/ui";

export type DiscoveredDevice = {
  address: string;
  onvifPort: number | null;
  name: string | null;
  hardware: string | null;
  manufacturer: string | null;
  via: string[];
  rtspOpen?: boolean;
  registeredAs: { id: string; name: string } | null;
};

export function DiscoveryDialog({ open, onClose, onRegister }: { open: boolean; onClose: () => void; onRegister: (d: DiscoveredDevice) => void }) {
  const suggestion = useQuery({ queryKey: ["discovery-suggestion"], queryFn: () => api.get<{ subnet: string }>("/api/system/discovery/suggestion"), enabled: open, staleTime: Infinity });
  const [subnet, setSubnet] = useState("");
  const [scanRtsp, setScanRtsp] = useState(true);
  const [results, setResults] = useState<DiscoveredDevice[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (suggestion.data?.subnet && !subnet) setSubnet(suggestion.data.subnet);
  }, [suggestion.data, subnet]);

  const scan = async () => {
    setLoading(true);
    setError(null);
    setResults(null);
    try {
      setResults(await api.post<DiscoveredDevice[]>("/api/system/discovery", { subnet, scanRtsp, timeoutMs: 5000 }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Descobrir câmeras na rede" size="lg">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          Envia sondas ONVIF (WS-Discovery) por multicast e para cada endereço da sub-rede, e opcionalmente procura portas RTSP abertas. Câmeras P2P sem ONVIF só aparecem na busca por RTSP.
        </p>
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto_auto]">
          <Field label="Sub-rede" hint="Até /22 (1022 endereços)">
            {(id, hint) => <Input id={id} aria-describedby={hint} value={subnet} onChange={(e) => setSubnet(e.target.value)} placeholder="192.168.1.0/24" />}
          </Field>
          <div className="pb-6">
            <Checkbox checked={scanRtsp} onChange={setScanRtsp} label="Procurar porta RTSP (554)" />
          </div>
          <Button variant="primary" className="mb-5" icon={<Radar className="size-4" />} loading={loading} onClick={scan}>
            Procurar
          </Button>
        </div>
        {error && <ErrorBox message={error} />}
        {loading && <Spinner label="Procurando dispositivos (até 30 segundos)…" />}
        {results &&
          (results.length === 0 ? (
            <EmptyState title="Nenhum dispositivo encontrado" description="Confira a sub-rede, se o ONVIF está habilitado nas câmeras e se o servidor tem rota até elas." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Endereço</th>
                  <th>Dispositivo</th>
                  <th>Detectado por</th>
                  <th className="text-right">Ação</th>
                </tr>
              </thead>
              <tbody>
                {results.map((d) => (
                  <tr key={d.address}>
                    <td className="tabular">
                      {d.address}
                      {d.onvifPort && <span className="text-xs text-muted">:{d.onvifPort}</span>}
                    </td>
                    <td>
                      <p>{[d.manufacturer, d.hardware].filter(Boolean).join(" ") || "Desconhecido"}</p>
                      {d.name && <p className="text-xs text-muted">{d.name}</p>}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1">
                        {d.via.map((v) => (
                          <Badge key={v} tone={v === "rtsp-scan" ? "neutral" : "primary"}>
                            {v === "rtsp-scan" ? "RTSP" : v === "multicast" ? "ONVIF multicast" : "ONVIF"}
                          </Badge>
                        ))}
                        {d.rtspOpen && !d.via.includes("rtsp-scan") && <Badge>RTSP</Badge>}
                      </div>
                    </td>
                    <td className="text-right">
                      {d.registeredAs ? (
                        <span className="text-xs text-muted">Cadastrada: {d.registeredAs.name}</span>
                      ) : (
                        <Button size="sm" variant="primary" onClick={() => onRegister(d)}>
                          Cadastrar
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ))}
      </div>
    </Dialog>
  );
}
