import { useTranslation } from '@/i18n';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Copy, KeyRound } from 'lucide-react';
import {
  Button, Card, CardBody, FormField, Input, PageHeader, Select,
} from '@/components/ui';
import { useToast } from '@/contexts/ToastContext';
import { useSession } from '@/contexts/SessionContext';
import { deviceService } from '@/services/deviceService';
import { ROUTES } from '@/routes/paths';

/**
 * Create a device record, then hand over its registration code.
 *
 * The record exists before the terminal does. That ordering is deliberate: the
 * admin decides which branch and counter a device belongs to, and the code is
 * what binds the physical terminal to that decision — rather than a device
 * arriving and announcing where it thinks it is.
 */
export default function DeviceFormPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { error: showError } = useToast();
  const { branches } = useSession();

  const [deviceId, setDeviceId] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [deviceModel, setDeviceModel] = useState('T5930');
  const [branchId, setBranchId] = useState(branches[0]?.id ?? '');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [paperWidth, setPaperWidth] = useState('80');

  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<{ deviceId: string; code: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const validate = () => {
    const found: Record<string, string> = {};

    if (!deviceId.trim()) found.deviceId = t('devicesPage.aDeviceIdIsRequired');
    else if (!/^[A-Z0-9-]+$/.test(deviceId.trim())) {
      /* It gets read aloud across a shop floor and typed on a terminal, so it
         stays to characters that survive that. */
      found.deviceId = t('devicesPage.useCapitalsDigitsAndHyphensOnly');
    }

    if (!deviceName.trim()) found.deviceName = t('devicesPage.aNameIsRequired');
    if (!branchId) found.branchId = t('devicesPage.chooseABranch');

    setErrors(found);
    return Object.keys(found).length === 0;
  };

  const submit = async () => {
    if (!validate()) return;

    setSaving(true);

    try {
      const result = await deviceService.create({
        deviceId: deviceId.trim().toUpperCase(),
        deviceName: deviceName.trim(),
        deviceModel: deviceModel.trim() || null,
        branchId,
        location: location.trim() || null,
        description: description.trim() || null,
        paperWidth: Number(paperWidth),
      });

      /* Stay on the page. The code is the only thing that matters now, it is
         shown once, and navigating away would lose it. */
      setCreated({ deviceId: result.deviceId, code: result.registrationCode });
    } catch (caught) {
      showError(t('devicesPage.couldNotCreateTheDevice2'), (caught as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (created) {
    return (
      <div className="mx-auto max-w-xl space-y-6">
        <PageHeader title={t('devicesPage.deviceCreated')} description={t('devicesPage.registerTheTerminalWithThisCode')} />

        <Card>
          <CardBody className="space-y-4 text-center">
            <KeyRound className="mx-auto h-8 w-8 text-brand-600" aria-hidden />

            <div>
              <p className="text-sm text-ink-500">{t('devicesPage.registrationCode')}</p>
              <p className="mt-1 font-mono text-3xl font-semibold tracking-widest text-ink-900">
                {created.code}
              </p>
              <p className="mt-2 text-xs text-ink-500">
                {t('devicesPage.validFor24HoursAndUsable2')}
              </p>
            </div>

            <Button
              variant="outline"
              onClick={() => {
                void navigator.clipboard?.writeText(created.code);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
            >
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copied ? 'Copied' : t('devicesPage.copyCode')}
            </Button>

            <div className="rounded-lg bg-ink-50 p-4 text-start text-sm text-ink-700">
              <p className="font-medium">{t('devicesPage.onTheTerminal')}</p>
              <ol className="mt-2 list-decimal space-y-1 ps-5 text-ink-600">
                <li>{t('devicesPage.openTheNazadPosApp')}</li>
                <li>{t('devicesPage.chooseRegisterDevice')}</li>
                <li>{t('devicesPage.enterThisCode')}</li>
              </ol>
              <p className="mt-3 text-xs text-ink-500">
                The terminal sends its serial number, which binds it to this
                record. A second terminal cannot use the same code.
              </p>
            </div>

            <div className="flex justify-center gap-2">
              <Button variant="outline" onClick={() => navigate(ROUTES.devices)}>
                {t('devicesPage.backToDevices2')}
              </Button>
              <Button
                onClick={() => navigate(ROUTES.deviceDetail.replace(':id', created.deviceId))}
              >
                {t('devicesPage.viewDevice2')}
              </Button>
            </div>
          </CardBody>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        title={t('devicesPage.addPosDevice')}
        description={t('devicesPage.createTheRecordFirstTheTerminal')}
      />

      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">
              {t('devicesPage.deviceInformation2')}
            </p>
          </div>

          <FormField label={t('devicesPage.deviceId')} required error={errors.deviceId}
                     hint={t('devicesPage.readAloudAndTypedOnThe')}>
            <Input
              dir="ltr"
              value={deviceId}
              onChange={(event) => setDeviceId(event.target.value.toUpperCase())}
              placeholder="POS-RYD-001"
            />
          </FormField>

          <FormField label={t('devicesPage.deviceName')} required error={errors.deviceName}>
            <Input
              value={deviceName}
              onChange={(event) => setDeviceName(event.target.value)}
              placeholder="SUNMI POS 01"
            />
          </FormField>

          <FormField label={t('devicesPage.deviceModel')} showOptional>
            <Input
              dir="ltr"
              value={deviceModel}
              onChange={(event) => setDeviceModel(event.target.value)}
              placeholder="T5930"
            />
          </FormField>

          <FormField label={t('devicesPage.branch')} required error={errors.branchId}>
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

          <FormField label={t('devicesPage.description')} showOptional>
            <Input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </FormField>

          <div className="mt-2 sm:col-span-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">
              {t('devicesPage.configuration2')}
            </p>
          </div>

          <FormField label={t('devicesPage.printer')}>
            <Input value={t('devicesPage.builtinSunmiPrinter')} disabled readOnly />
          </FormField>

          <FormField label={t('devicesPage.paperWidth')}
                     hint={t('devicesPage.theReceiptFormatterUsesThisTo')}>
            <Select
              value={paperWidth}
              onChange={setPaperWidth}
              options={[
                { value: '58', label: '58 mm (32 characters)' },
                { value: '80', label: '80 mm (48 characters)' },
              ]}
            />
          </FormField>
        </CardBody>
      </Card>

      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => navigate(ROUTES.devices)} disabled={saving}>
          {t('devicesPage.cancel2')}
        </Button>
        <Button onClick={() => void submit()} loading={saving}>
          {t('devicesPage.createDevice2')}
        </Button>
      </div>
    </div>
  );
}
