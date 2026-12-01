import { useTranslation } from '@/i18n';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle, CheckCircle2, Radar, RefreshCw, ShieldCheck, Wifi, XCircle,
} from 'lucide-react';
import { Badge, Button, FormField, Input, Modal, Select } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useToast } from '@/contexts/ToastContext';
import { useSession } from '@/contexts/SessionContext';
import { discoveryService } from '@/services/discoveryService';
import type { DiscoveredDevice } from '@/services/api/discoveryApi';
import { ROUTES } from '@/routes/paths';

/**
 * Find a terminal without typing its address.
 *
 * **There is no scan.** The server cannot see a shop's network, so an
 * unregistered terminal announces itself and this reads what has arrived.
 * The wording throughout says "listening", never "scanning", and there is no
 * progress bar — a bar implies a search with an end, and this has neither.
 */
export default function FindDeviceModal({
  open, onClose, onConnected,
}: {
  open: boolean;
  onClose: () => void;
  onConnected: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { error: showError, success } = useToast();
  const { branches } = useSession();

  const [phase, setPhase] = useState<'idle' | 'looking' | 'results' | 'error'>('idle');
  const [devices, setDevices] = useState<DiscoveredDevice[]>([]);
  const [failure, setFailure] = useState('');

  const [selected, setSelected] = useState<DiscoveredDevice | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyPhase, setVerifyPhase] = useState('');
  const [verified, setVerified] = useState<{ ok: boolean; message: string } | null>(null);

  const [deviceId, setDeviceId] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [branchId, setBranchId] = useState('');
  const [location, setLocation] = useState('');
  const [connecting, setConnecting] = useState(false);

  const look = async () => {
    setPhase('looking');
    setFailure('');

    try {
      const found = await discoveryService.list(120);
      setDevices(found);
      setPhase('results');
    } catch (caught) {
      setFailure((caught as Error).message);
      setPhase('error');
    }
  };

  const choose = (device: DiscoveredDevice) => {
    setSelected(device);
    setVerified(null);
    setDeviceId(device.claimedDeviceId ?? '');
    setDeviceName(device.deviceName ?? 'SUNMI POS');
    setBranchId(branches[0]?.id ?? '');
    setLocation('');
  };

  const verify = async () => {
    if (!selected) return;

    setVerifying(true);
    setVerifyPhase(t('devicesPage.askingTheTerminal2'));

    try {
      const outcome = await discoveryService.verify(selected.serialNumber, (progress) => {
        setVerifyPhase(
          progress.phase === 'issued' ? 'Asking the terminal…'
            : progress.phase === 'waiting'
              ? `Waiting for a reply… ${Math.round(progress.elapsedMs / 1000)}s`
              : t('devicesPage.done'),
        );
      });

      setVerified({ ok: outcome.verified, message: outcome.message });
    } catch (caught) {
      showError(t('devicesPage.verificationFailed2'), (caught as Error).message);
    } finally {
      setVerifying(false);
      setVerifyPhase('');
    }
  };

  const connect = async () => {
    if (!selected) return;

    if (!deviceId.trim() || !branchId) {
      showError(t('devicesPage.missingDetails2'), t('devicesPage.aDeviceIdAndABranch'));
      return;
    }

    setConnecting(true);

    try {
      await discoveryService.connect({
        serialNumber: selected.serialNumber,
        deviceId: deviceId.trim().toUpperCase(),
        branchId,
        location: location.trim() || null,
        deviceName: deviceName.trim(),
      });

      success(
        t('devicesPage.deviceConnected'),
        t('devicesPage.theTerminalWillFinishRegisteringItself'),
      );

      onConnected();
      onClose();
    } catch (caught) {
      showError(t('devicesPage.couldNotConnectTheDevice2'), (caught as Error).message);
    } finally {
      setConnecting(false);
    }
  };

  const seen = (device: DiscoveredDevice) =>
    device.secondsSinceSeen < 60
      ? `${device.secondsSinceSeen}s ago`
      : `${Math.floor(device.secondsSinceSeen / 60)} min ago`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('devicesPage.findAPosDevice')}
      /* Roughly three-quarters of the viewport, as asked. */
      className="h-[75vh] w-[75vw] max-w-none"
      dismissible={!connecting}
    >
      <div className="flex h-full flex-col">
        <p className="text-sm text-ink-600">
          Terminals running the Nazad POS app announce themselves while they are
          unregistered. This shows the ones heard from in the last two minutes.
        </p>

        <div className="mt-4 flex items-center justify-between gap-3 rounded-lg bg-ink-50 px-3 py-2">
          <span className="flex items-center gap-2 text-sm text-ink-700">
            <Wifi className="h-4 w-4 text-ink-400" aria-hidden />
            {t('devicesPage.listeningForAnnouncements2')}
          </span>

          <Button
            variant="outline"
            size="sm"
            onClick={() => void look()}
            loading={phase === 'looking'}
          >
            <RefreshCw className="h-4 w-4" />
            {phase === 'idle' ? 'Start listening' : t('devicesPage.lookAgain')}
          </Button>
        </div>

        <div className="mt-4 min-h-0 flex-1 overflow-auto">
          {phase === 'idle' && (
            <Empty
              icon={<Radar className="h-8 w-8 text-ink-300" />}
              title={t('devicesPage.nothingLookedForYet')}
              body={t('devicesPage.pressStartListeningToSeeWhich')}
            />
          )}

          {phase === 'looking' && (
            <Empty
              icon={<Radar className="h-8 w-8 animate-pulse text-brand-500" />}
              title={t('devicesPage.listening')}
              /* No bar. Nothing here has a percentage, and implying one would
                 be inventing progress the server cannot report. */
              body={t('devicesPage.readingAnnouncementsFromTheLastTwo')}
            />
          )}

          {phase === 'error' && (
            <Empty
              icon={<AlertTriangle className="h-8 w-8 text-amber-500" />}
              title={t('devicesPage.couldNotReadAnnouncements')}
              body={failure || t('devicesPage.theRequestFailed')}
              action={<Button variant="outline" onClick={() => void look()}>{t('devicesPage.tryAgain')}</Button>}
            />
          )}

          {phase === 'results' && devices.length === 0 && (
            <Empty
              icon={<Radar className="h-8 w-8 text-ink-300" />}
              title={t('devicesPage.noTerminalsHeardFrom')}
              body={
                <ul className="mx-auto mt-2 max-w-md list-disc space-y-1 ps-5 text-start text-sm text-ink-500">
                  <li>{t('devicesPage.theTerminalIsSwitchedOn')}</li>
                  <li>{t('devicesPage.theNazadPosAppIsOpen')}</li>
                  <li>{t('devicesPage.theTerminalHasInternetAccess')}</li>
                  <li>{t('devicesPage.itIsNotAlreadyRegisteredRegistered')}</li>
                </ul>
              }
              action={<Button variant="outline" onClick={() => void look()}>{t('devicesPage.lookAgain')}</Button>}
            />
          )}

          {phase === 'results' && devices.length > 0 && !selected && (
            <>
              <p className="mb-3 text-sm font-medium text-ink-700">
                {devices.length} terminal{devices.length === 1 ? '' : 's'} heard from
              </p>

              <div className="grid gap-3 xl:grid-cols-2">
                {devices.map((device) => (
                  <article
                    key={device.serialNumber}
                    className="rounded-lg border border-ink-200 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-ink-900">
                          {device.deviceName ?? t('devicesPage.sunmiTerminal')}
                        </p>
                        <p className="font-mono text-xs text-ink-500">
                          {device.serialNumber}
                        </p>
                      </div>
                      <StatusBadge status={device.discoveryStatus} />
                    </div>

                    <dl className="mt-3 space-y-1 text-xs text-ink-600">
                      <Line label={t('devicesPage.model')} value={`${device.manufacturer ?? '—'} ${device.deviceModel ?? ''}`} />
                      <Line label={t('devicesPage.app')} value={device.appVersion ?? '—'} />
                      <Line label={t('devicesPage.network')} value={device.networkName ?? '—'} />
                      {/* Shown to help recognise the terminal, never used as
                          identity — an address changes with every lease. */}
                      <Line label={t('devicesPage.localAddress')} value={device.localIpAddress ?? '—'} />
                      <Line label={t('devicesPage.lastHeard')} value={seen(device)} />
                    </dl>

                    <div className="mt-3 flex justify-end gap-2">
                      {device.discoveryStatus === 'already_registered' ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            onClose();
                            navigate(
                              ROUTES.deviceDetail.replace(':id', device.matchedDeviceId ?? ''),
                            );
                          }}
                        >
                          {t('devicesPage.openDevice2')}
                        </Button>
                      ) : (
                        <Button size="sm" onClick={() => choose(device)}>
                          {t('devicesPage.connect2')}
                        </Button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}

          {selected && (
            <div className="mx-auto max-w-xl space-y-4">
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="text-sm text-ink-500 hover:underline"
              >
                ← Back to the list
              </button>

              <div className="rounded-lg border border-ink-200 p-4">
                <p className="font-medium text-ink-900">
                  {selected.deviceName ?? t('devicesPage.sunmiTerminal')}
                </p>
                <p className="font-mono text-xs text-ink-500">{selected.serialNumber}</p>

                <dl className="mt-3 space-y-1 text-xs text-ink-600">
                  <Line label={t('devicesPage.model')} value={`${selected.manufacturer ?? '—'} ${selected.deviceModel ?? ''}`} />
                  <Line label={t('devicesPage.localAddress')} value={selected.localIpAddress ?? '—'} />
                  <Line label={t('devicesPage.network')} value={selected.networkName ?? '—'} />
                </dl>
              </div>

              {/* Verification before registration. Discovery is a claim by an
                  unauthenticated stranger until the terminal answers. */}
              <div className="rounded-lg border border-ink-200 p-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-sm font-medium text-ink-800">
                    <ShieldCheck className="h-4 w-4 text-ink-400" aria-hidden />
                    {t('devicesPage.verifyTheTerminal2')}
                  </span>

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void verify()}
                    loading={verifying}
                  >
                    {verifying ? verifyPhase : t('devicesPage.verify')}
                  </Button>
                </div>

                {verified && (
                  <p
                    className={cn(
                      'mt-3 flex items-start gap-2 text-sm',
                      verified.ok ? 'text-emerald-700' : 'text-amber-700',
                    )}
                  >
                    {verified.ok
                      ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                      : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
                    {verified.message}
                  </p>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label={t('devicesPage.deviceId')} required
                           hint={t('devicesPage.readAloudAndTypedOnTerminals')}>
                  <Input
                    dir="ltr"
                    value={deviceId}
                    onChange={(event) => setDeviceId(event.target.value.toUpperCase())}
                    placeholder="POS-RYD-001"
                  />
                </FormField>

                <FormField label={t('devicesPage.deviceName')} required>
                  <Input
                    value={deviceName}
                    onChange={(event) => setDeviceName(event.target.value)}
                  />
                </FormField>

                <FormField label={t('devicesPage.branch')} required>
                  <Select
                    value={branchId}
                    onChange={setBranchId}
                    placeholder={t('devicesPage.chooseABranch')}
                    options={branches.map((b) => ({ value: b.id, label: b.nameEn }))}
                  />
                </FormField>

                <FormField label={t('devicesPage.location')} showOptional>
                  <Input
                    value={location}
                    onChange={(event) => setLocation(event.target.value)}
                    placeholder={t('devicesPage.counter01')}
                  />
                </FormField>
              </div>
            </div>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-3 border-t border-ink-200 pt-3">
          <p className="text-xs text-ink-500">
            {t('devicesPage.aTerminalOnlyAppearsWhileIt2')}
          </p>

          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={connecting}>
              {t('devicesPage.close2')}
            </Button>

            {selected && (
              <Button
                onClick={() => void connect()}
                loading={connecting}
                /* Verification is required first — the button stays inert until
                   the terminal has answered, whichever way it answered. */
                disabled={!verified}
              >
                {t('devicesPage.connectAndRegister2')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function StatusBadge({ status }: { status: DiscoveredDevice['discoveryStatus'] }) {
  const { t } = useTranslation();
  if (status === 'already_registered') {
    return <Badge tone="success"><CheckCircle2 className="h-3 w-3" /> {t('devicesPage.registered2')}</Badge>;
  }
  if (status === 'awaiting_registration') {
    return <Badge tone="warning">{t('devicesPage.awaitingRegistration')}</Badge>;
  }
  return <Badge tone="info">{t('devicesPage.available')}</Badge>;
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-ink-400">{label}</dt>
      <dd className="truncate text-end">{value}</dd>
    </div>
  );
}

function Empty({
  icon, title, body, action,
}: {
  icon: React.ReactNode;
  title: string;
  body: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 py-10 text-center">
      {icon}
      <p className="font-medium text-ink-800">{title}</p>
      <div className="max-w-md text-sm text-ink-500">{body}</div>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export { XCircle };
