import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Info, Radar, Stethoscope, XCircle } from "lucide-react";
import { api, errorMessage } from "../../api/client";
import { keys, useDrivers, useGroups } from "../../api/queries";
import type { Camera } from "../../api/types";
import { useToast } from "../../components/toast";
import { Button, cx, Dialog, ErrorBox, Field, Input, Select, Switch } from "../../components/ui";

type FormState = {
  name: string;
  location: string;
  groupId: string;
  vendor: string;
  model: string;
  protocol: "rtsp" | "onvif";
  host: string;
  macAddress: string;
  httpPort: string;
  rtspPort: string;
  rtspTransport: "tcp" | "udp" | "auto";
  customRecorder: boolean;
  onvifPort: string;
  username: string;
  password: string;
  streamUrlMain: string;
  streamUrlSub: string;
  audioUrl: string;
  resolution: string;
  codec: string;
  transcode: boolean;
  hasAudio: boolean;
  hasPtz: boolean;
  enabled: boolean;
};

const empty: FormState = {
  name: "",
  location: "",
  groupId: "",
  vendor: "generic-rtsp",
  model: "",
  protocol: "rtsp",
  host: "",
  macAddress: "",
  httpPort: "80",
  rtspPort: "554",
  rtspTransport: "tcp",
  customRecorder: false,
  onvifPort: "",
  username: "",
  password: "",
  streamUrlMain: "",
  streamUrlSub: "",
  audioUrl: "",
  resolution: "",
  codec: "",
  transcode: false,
  hasAudio: false,
  hasPtz: false,
  enabled: true,
};

function fromCamera(c: Camera): FormState {
  return {
    name: c.name,
    location: c.location ?? "",
    groupId: c.groupId ?? "",
    vendor: c.vendor,
    model: c.model ?? "",
    protocol: c.protocol ?? "rtsp",
    host: c.host ?? "",
    macAddress: c.macAddress ?? "",
    httpPort: String(c.httpPort ?? 80),
    rtspPort: String(c.rtspPort ?? 554),
    rtspTransport: c.rtspTransport ?? "tcp",
    customRecorder: c.customRecorder ?? false,
    onvifPort: c.onvifPort ? String(c.onvifPort) : "",
    username: c.username ?? "",
    password: "",
    streamUrlMain: c.streamUrlMain ?? "",
    streamUrlSub: c.streamUrlSub ?? "",
    audioUrl: c.audioUrl ?? "",
    resolution: c.resolution ?? "",
    codec: c.codec ?? "",
    transcode: c.transcode,
    hasAudio: c.hasAudio,
    hasPtz: c.hasPtz,
    enabled: c.enabled,
  };
}

type Detection = {
  ok: boolean;
  message: string;
  errorKind?: string;
  streamUrlMain?: string;
  streamUrlSub?: string;
  codec?: string;
  resolution?: string;
  hasAudio?: boolean;
  hasPtz?: boolean;
  onvifPort?: number;
  rtspTransport?: "tcp" | "udp";
  onvif?: { manufacturer?: string; model?: string };
  attempts: { url: string; ok: boolean; message: string }[];
};

type Probe = { ok: boolean; message?: string; latencyMs?: number };
type TestResult = {
  network: { http: Probe; rtsp: Probe; onvif?: Probe };
  video: { ok: boolean; message?: string; video?: { codec: string; width?: number; height?: number; fps?: number } };
  audio: { ok: boolean; message: string };
  transport?: "tcp" | "udp" | null;
  browserCompatible?: boolean;
  hint?: string;
};

function ResultLine({ ok, label, detail }: { ok: boolean; label: string; detail?: string }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="OK" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Falha" />}
      <span>
        <span className="font-medium">{label}</span>
        {detail && <span className="text-muted"> — {detail}</span>}
      </span>
    </li>
  );
}

export type CameraPrefill = Partial<Pick<FormState, "name" | "host" | "vendor" | "protocol" | "onvifPort" | "model">>;

export function CameraForm({ camera, open, onClose, prefill }: { camera: Camera | null; open: boolean; onClose: () => void; prefill?: CameraPrefill | null }) {
  const drivers = useDrivers();
  const groups = useGroups();
  const queryClient = useQueryClient();
  const notify = useToast();
  const [form, setForm] = useState<FormState>(empty);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [detection, setDetection] = useState<Detection | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(camera ? fromCamera(camera) : { ...empty, ...(prefill ?? {}) });
    setError(null);
    setDetection(null);
    setTest(null);
  }, [open, camera, prefill]);

  const driver = useMemo(() => drivers.data?.find((d) => d.id === form.vendor), [drivers.data, form.vendor]);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  const changeVendor = (vendor: string) => {
    const d = drivers.data?.find((x) => x.id === vendor);
    setForm((f) => ({
      ...f,
      vendor,
      protocol: vendor === "onvif" ? "onvif" : f.protocol,
      httpPort: d ? String(d.defaults.httpPort) : f.httpPort,
      rtspPort: d ? String(d.defaults.rtspPort) : f.rtspPort,
      onvifPort: d?.defaults.onvifPort ? String(d.defaults.onvifPort) : "",
      username: f.username || d?.defaults.username || "",
      hasPtz: f.hasPtz || Boolean(d?.capabilities.ptz && vendor === "onvif"),
    }));
  };

  const connectionPayload = () => ({
    cameraId: camera?.id,
    vendor: form.vendor,
    host: form.host.trim(),
    httpPort: Number(form.httpPort) || 80,
    rtspPort: Number(form.rtspPort) || 554,
    rtspTransport: form.rtspTransport,
    onvifPort: form.onvifPort ? Number(form.onvifPort) : null,
    username: form.username || null,
    password: form.password || undefined,
    streamUrlMain: form.streamUrlMain || null,
    audioUrl: form.audioUrl || null,
  });

  const detect = async () => {
    setDetecting(true);
    setDetection(null);
    try {
      const result = await api.post<Detection>("/api/cameras/detect", connectionPayload());
      setDetection(result);
      if (result.rtspTransport) {
        const transport = result.rtspTransport;
        setForm((f) => ({
          ...f,
          rtspTransport: transport,
          streamUrlMain: f.streamUrlMain || result.streamUrlMain || "",
          streamUrlSub: f.streamUrlSub || result.streamUrlSub || "",
        }));
      }
      if (result.ok) {
        setForm((f) => ({
          ...f,
          streamUrlMain: result.streamUrlMain ?? f.streamUrlMain,
          streamUrlSub: result.streamUrlSub ?? "",
          codec: result.codec ?? f.codec,
          resolution: result.resolution ?? f.resolution,
          hasAudio: result.hasAudio ?? f.hasAudio,
          hasPtz: result.hasPtz ?? f.hasPtz,
          onvifPort: result.onvifPort ? String(result.onvifPort) : f.onvifPort,
          model: f.model || [result.onvif?.manufacturer, result.onvif?.model].filter(Boolean).join(" "),
          transcode: result.codec === "hevc" ? true : f.transcode,
        }));
      }
    } catch (err) {
      setDetection({ ok: false, message: errorMessage(err), attempts: [] });
    } finally {
      setDetecting(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.post<TestResult>("/api/cameras/test", connectionPayload()));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const payload = {
      name: form.name,
      location: form.location || null,
      groupId: form.groupId || null,
      vendor: form.vendor,
      model: form.model || null,
      protocol: form.protocol,
      host: form.host.trim(),
      macAddress: form.macAddress.trim() || null,
      httpPort: Number(form.httpPort),
      rtspPort: Number(form.rtspPort),
      rtspTransport: form.rtspTransport,
      customRecorder: form.customRecorder,
      onvifPort: form.onvifPort ? Number(form.onvifPort) : null,
      username: form.username || null,
      ...(form.password ? { password: form.password } : {}),
      streamUrlMain: form.streamUrlMain || null,
      streamUrlSub: form.streamUrlSub || null,
      audioUrl: form.audioUrl || null,
      resolution: form.resolution || null,
      codec: form.codec || null,
      transcode: form.transcode,
      hasAudio: form.hasAudio,
      hasPtz: form.hasPtz,
      enabled: form.enabled,
    };
    try {
      if (camera) await api.patch(`/api/cameras/${camera.id}`, payload);
      else await api.post("/api/cameras", payload);
      await queryClient.invalidateQueries({ queryKey: keys.cameras });
      notify(camera ? "Câmera atualizada" : "Câmera cadastrada — conectando ao stream…", "success");
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const canProbe = form.host.trim().length > 0;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={camera ? `Editar câmera — ${camera.name}` : "Cadastrar câmera"}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="camera-form" variant="primary" loading={saving}>
            Salvar
          </Button>
        </>
      }
    >
      <form id="camera-form" onSubmit={submit} className="flex flex-col gap-6" noValidate>
        {error && <ErrorBox message={error} />}

        <fieldset className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <legend className="mb-3 text-sm font-semibold text-muted uppercase">Identificação</legend>
          <Field label="Nome da câmera *">{(id) => <Input id={id} value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={80} required />}</Field>
          <Field label="Localização">{(id) => <Input id={id} value={form.location} onChange={(e) => set("location", e.target.value)} maxLength={120} placeholder="Ex.: Portaria — portão 2" />}</Field>
          <Field label="Grupo / categoria">
            {(id) => (
              <Select id={id} value={form.groupId} onChange={(e) => set("groupId", e.target.value)}>
                <option value="">Sem grupo</option>
                {groups.data?.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Marca (driver)">
            {(id) => (
              <Select id={id} value={form.vendor} onChange={(e) => changeVendor(e.target.value)}>
                {drivers.data?.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Modelo">{(id) => <Input id={id} value={form.model} onChange={(e) => set("model", e.target.value)} maxLength={80} />}</Field>
          <Field label="Protocolo">
            {(id) => (
              <Select id={id} value={form.protocol} onChange={(e) => set("protocol", e.target.value as FormState["protocol"])}>
                <option value="rtsp">RTSP</option>
                <option value="onvif">ONVIF + RTSP</option>
              </Select>
            )}
          </Field>
          {driver?.notes && (
            <div className="flex gap-2 rounded-lg bg-primary-soft p-3 text-xs text-primary sm:col-span-2">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>{driver.notes}</p>
            </div>
          )}
        </fieldset>

        <fieldset className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <legend className="mb-3 text-sm font-semibold text-muted uppercase">Conexão</legend>
          <Field label="Endereço IP ou hostname *" className="col-span-2">
            {(id) => <Input id={id} value={form.host} onChange={(e) => set("host", e.target.value)} placeholder="192.168.1.20" maxLength={253} required />}
          </Field>
          <Field label="Endereço MAC (opcional)" hint="Só para consulta/anotação — a relocalização automática de IP não usa isso, funciona testando as credenciais já salvas." className="col-span-2">
            {(id) => <Input id={id} value={form.macAddress} onChange={(e) => set("macAddress", e.target.value)} placeholder="aa:bb:cc:dd:ee:ff" maxLength={17} />}
          </Field>
          <Field label="Porta HTTP">{(id) => <Input id={id} type="number" min={1} max={65535} value={form.httpPort} onChange={(e) => set("httpPort", e.target.value)} />}</Field>
          <Field label="Porta RTSP">{(id) => <Input id={id} type="number" min={1} max={65535} value={form.rtspPort} onChange={(e) => set("rtspPort", e.target.value)} />}</Field>
          <Field label="Transporte RTSP" hint="Algumas câmeras (ex.: várias Yoosee) só aceitam UDP">
            {(id, hint) => (
              <Select id={id} aria-describedby={hint} value={form.rtspTransport} onChange={(e) => set("rtspTransport", e.target.value as FormState["rtspTransport"])}>
                <option value="tcp">TCP (recomendado)</option>
                <option value="udp">UDP</option>
                <option value="auto">Automático</option>
              </Select>
            )}
          </Field>
          <Field label="Porta ONVIF">{(id) => <Input id={id} type="number" min={1} max={65535} value={form.onvifPort} onChange={(e) => set("onvifPort", e.target.value)} placeholder="—" />}</Field>
          <Field label="Usuário">{(id) => <Input id={id} value={form.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" maxLength={64} />}</Field>
          <Field label="Senha" className="col-span-2" hint={camera?.hasPassword ? "Deixe em branco para manter a senha atual (armazenada criptografada)" : "Armazenada com criptografia AES-256"}>
            {(id, hint) => <Input id={id} type="password" aria-describedby={hint} value={form.password} onChange={(e) => set("password", e.target.value)} autoComplete="new-password" maxLength={128} placeholder={camera?.hasPassword ? "•••••••• (mantida)" : ""} />}
          </Field>
          <div className="col-span-2 flex flex-wrap gap-2 sm:col-span-4">
            <Button onClick={detect} loading={detecting} disabled={!canProbe || testing} icon={<Radar className="size-4" />}>
              Detectar stream automaticamente
            </Button>
            <Button onClick={runTest} loading={testing} disabled={!canProbe || detecting} icon={<Stethoscope className="size-4" />}>
              Testar conexão, vídeo e áudio
            </Button>
          </div>

          {detection && (
            <div className={cx("col-span-2 rounded-lg border p-3 text-sm sm:col-span-4", detection.ok ? "border-success/40 bg-success-soft" : "border-danger/40 bg-danger-soft")} role="status">
              <p className={cx("font-medium", detection.ok ? "text-success" : "text-danger")}>{detection.message}</p>
              {detection.attempts.length > 0 && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-muted">Tentativas ({detection.attempts.length})</summary>
                  <ul className="mt-2 flex flex-col gap-1">
                    {detection.attempts.map((a, i) => (
                      <ResultLine key={i} ok={a.ok} label={a.url} detail={a.message} />
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {test && (
            <div className="col-span-2 rounded-lg border border-border bg-surface-2 p-3 sm:col-span-4" role="status">
              <ul className="flex flex-col gap-1.5">
                <ResultLine ok={test.network.http.ok} label={`Porta HTTP ${form.httpPort}`} detail={test.network.http.ok ? `${test.network.http.latencyMs} ms` : test.network.http.message} />
                <ResultLine ok={test.network.rtsp.ok} label={`Porta RTSP ${form.rtspPort}`} detail={test.network.rtsp.ok ? `${test.network.rtsp.latencyMs} ms` : test.network.rtsp.message} />
                {test.network.onvif && <ResultLine ok={test.network.onvif.ok} label={`Porta ONVIF ${form.onvifPort}`} detail={test.network.onvif.ok ? `${test.network.onvif.latencyMs} ms` : test.network.onvif.message} />}
                {test.transport && <ResultLine ok label="Transporte" detail={test.transport.toUpperCase()} />}
                <ResultLine
                  ok={test.video.ok}
                  label="Vídeo"
                  detail={test.video.ok && test.video.video ? `${test.video.video.codec.toUpperCase()} ${test.video.video.width}×${test.video.video.height} ${test.video.video.fps ?? ""} fps` : test.video.message}
                />
                <ResultLine ok={test.audio.ok} label="Áudio" detail={test.audio.message} />
              </ul>
              {test.hint && <p className="mt-2 text-xs text-warning">{test.hint}</p>}
            </div>
          )}
        </fieldset>

        <fieldset className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <legend className="mb-3 text-sm font-semibold text-muted uppercase">Stream</legend>
          <Field label="URL de transmissão (principal)" className="sm:col-span-2" hint="rtsp://IP:porta/caminho — sem usuário e senha na URL">
            {(id, hint) => <Input id={id} aria-describedby={hint} value={form.streamUrlMain} onChange={(e) => set("streamUrlMain", e.target.value)} placeholder="rtsp://192.168.1.20:554/onvif1" />}
          </Field>
          <Field label="URL do substream (opcional)" className="sm:col-span-2" hint="Usado na grade para economizar banda e na detecção de movimento">
            {(id, hint) => <Input id={id} aria-describedby={hint} value={form.streamUrlSub} onChange={(e) => set("streamUrlSub", e.target.value)} placeholder="rtsp://192.168.1.20:554/onvif2" />}
          </Field>
          <Field label="URL de áudio (opcional)" className="sm:col-span-2">
            {(id) => <Input id={id} value={form.audioUrl} onChange={(e) => set("audioUrl", e.target.value)} placeholder="Somente se o áudio vier em URL separada" />}
          </Field>
          <Field label="Resolução">{(id) => <Input id={id} value={form.resolution} onChange={(e) => set("resolution", e.target.value)} placeholder="1920x1080" />}</Field>
          <Field label="Codec">{(id) => <Input id={id} value={form.codec} onChange={(e) => set("codec", e.target.value)} placeholder="h264 / hevc" />}</Field>
          <div className="flex flex-col gap-4 sm:col-span-2">
            <Switch checked={form.transcode} onChange={(v) => set("transcode", v)} label="Transcodificar para H.264" description="Necessário para câmeras H.265 em navegadores sem suporte. Consome CPU do servidor." />
            <Switch checked={form.hasAudio} onChange={(v) => set("hasAudio", v)} label="Possui áudio" />
            <Switch checked={form.hasPtz} onChange={(v) => set("hasPtz", v)} label="Possui PTZ (motorizada)" />
            <Switch checked={form.enabled} onChange={(v) => set("enabled", v)} label="Câmera ativa" description="Câmeras desativadas não são conectadas nem gravadas." />
            <Switch
              checked={form.customRecorder}
              onChange={(v) => set("customRecorder", v)}
              label="Gravação alternativa (compatibilidade)"
              description="Ative só se as gravações desta câmera saírem com vídeo quebrado/preto mesmo a imagem ao vivo funcionando — grava via um processo próprio em vez do gravador nativo."
            />
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}
