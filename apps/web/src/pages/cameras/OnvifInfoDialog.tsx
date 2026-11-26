import { useQuery } from "@tanstack/react-query";
import { api, errorMessage } from "../../api/client";
import type { Camera } from "../../api/types";
import { Dialog, ErrorBox, Spinner, Table } from "../../components/ui";

type OnvifInfo = {
  port: number;
  manufacturer?: string;
  model?: string;
  firmwareVersion?: string;
  serialNumber?: string;
  hardwareId?: string;
  hasPtz: boolean;
  profiles: { token: string; name: string; encoding?: string; width?: number; height?: number; streamUri?: string }[];
};

export function OnvifInfoDialog({ camera, onClose }: { camera: Camera | null; onClose: () => void }) {
  const info = useQuery({
    queryKey: ["onvif", camera?.id],
    queryFn: () => api.get<OnvifInfo>(`/api/cameras/${camera!.id}/onvif`),
    enabled: Boolean(camera),
    retry: false,
    staleTime: 60_000,
  });

  return (
    <Dialog open={Boolean(camera)} onClose={onClose} title={`Informações ONVIF — ${camera?.name ?? ""}`} size="lg">
      {info.isLoading ? (
        <Spinner label="Consultando a câmera via ONVIF…" />
      ) : info.error ? (
        <ErrorBox message={`${errorMessage(info.error)}. Verifique a porta ONVIF e se o recurso está habilitado na câmera.`} onRetry={() => void info.refetch()} />
      ) : info.data ? (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {[
              ["Fabricante", info.data.manufacturer],
              ["Modelo", info.data.model],
              ["Firmware", info.data.firmwareVersion],
              ["Número de série", info.data.serialNumber],
              ["Hardware", info.data.hardwareId],
              ["Porta ONVIF", String(info.data.port)],
              ["PTZ", info.data.hasPtz ? "Suportado" : "Não suportado"],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 border-b border-border py-1">
                <dt className="text-muted">{k}</dt>
                <dd className="text-right font-medium">{v || "—"}</dd>
              </div>
            ))}
          </dl>
          <h3 className="text-sm font-semibold">Perfis de vídeo</h3>
          <Table>
            <thead>
              <tr>
                <th>Perfil</th>
                <th>Codec</th>
                <th>Resolução</th>
                <th>URL RTSP</th>
              </tr>
            </thead>
            <tbody>
              {info.data.profiles.map((p) => (
                <tr key={p.token}>
                  <td>{p.name}</td>
                  <td>{p.encoding ?? "—"}</td>
                  <td>{p.width ? `${p.width}×${p.height}` : "—"}</td>
                  <td className="text-xs break-all">{p.streamUri ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : null}
    </Dialog>
  );
}
