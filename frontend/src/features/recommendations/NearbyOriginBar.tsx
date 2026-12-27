import { useEffect, useState } from 'react';
import { useAppPreferences } from '../../app/providers/AppPreferences';
import { Badge, Button, Card, Icon, Input } from '../../shared/ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../shared/ui/Dialog';
import { searchAddress, type GeocodedPlace } from '../places/geocoding';
import { NEARBY_CITY_PRESETS, type NearbyCityPreset } from './nearbyRanking';
import type { OriginLocation } from './recommendation-engine';

const SAVED_CITY_STORAGE_KEY = 'smarttravel:nearby-city';

export function readSavedNearbyCityKey(): string {
  try {
    const raw = window.localStorage.getItem(SAVED_CITY_STORAGE_KEY) ?? '';
    if (NEARBY_CITY_PRESETS.some(city => city.key === raw)) return raw;
  } catch {
    // Ignore storage errors
  }
  return 'ha-noi';
}

export function saveNearbyCityKey(key: string): void {
  if (!NEARBY_CITY_PRESETS.some(city => city.key === key)) return;
  try {
    window.localStorage.setItem(SAVED_CITY_STORAGE_KEY, key);
  } catch {
    // Ignore storage errors
  }
}

export function originFromCityPreset(city: NearbyCityPreset, locale: 'vi' | 'en'): OriginLocation {
  return {
    label: locale === 'en' ? city.labelEn : city.labelVi,
    latitude: city.latitude,
    longitude: city.longitude,
    source: 'city',
  };
}

export function resolveDefaultNearbyOrigin(locale: 'vi' | 'en'): OriginLocation {
  const key = readSavedNearbyCityKey();
  const preset = NEARBY_CITY_PRESETS.find(city => city.key === key) ?? NEARBY_CITY_PRESETS[0];
  return originFromCityPreset(preset, locale);
}

export interface NearbyOriginBarProps {
  origin: OriginLocation;
  onChangeOrigin: (next: OriginLocation) => void;
}

export function NearbyOriginBar({ origin, onChangeOrigin }: NearbyOriginBarProps) {
  const { locale, text } = useAppPreferences();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [geoBusy, setGeoBusy] = useState(false);
  const [geoError, setGeoError] = useState('');
  const [addressQuery, setAddressQuery] = useState('');
  const [suggestions, setSuggestions] = useState<GeocodedPlace[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');

  useEffect(() => {
    if (!dialogOpen) return;
    const trimmed = addressQuery.trim();
    if (trimmed.length < 3) {
      setSuggestions([]);
      setSearchError('');
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchLoading(true);
      setSearchError('');
      try {
        const results = await searchAddress(trimmed);
        if (!cancelled) setSuggestions(results);
      } catch (err) {
        if (!cancelled) {
          setSuggestions([]);
          setSearchError(err instanceof Error ? err.message : text('Không tìm được địa chỉ.', 'Could not find address.'));
        }
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addressQuery, dialogOpen, text]);

  const handleUseMyLocation = () => {
    setGeoError('');
    if (!navigator.geolocation) {
      setGeoError(
        text(
          'Trình duyệt không hỗ trợ định vị. Đang giữ khu vực đã chọn.',
          'Geolocation is not supported in this browser. Keeping the selected city.',
        ),
      );
      return;
    }
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      pos => {
        setGeoBusy(false);
        onChangeOrigin({
          label: text('Vị trí của bạn', 'Your location'),
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          source: 'geolocation',
        });
      },
      () => {
        setGeoBusy(false);
        setGeoError(
          text(
            'Không thể truy cập vị trí của bạn. Đang giữ tâm thành phố đã chọn.',
            'Could not access your location. Keeping the selected city center.',
          ),
        );
      },
      { enableHighAccuracy: false, timeout: 8000 },
    );
  };

  const handleSelectCity = (city: NearbyCityPreset) => {
    setGeoError('');
    saveNearbyCityKey(city.key);
    onChangeOrigin(originFromCityPreset(city, locale));
    setDialogOpen(false);
    setAddressQuery('');
    setSuggestions([]);
  };

  const handleSelectAddress = (place: GeocodedPlace) => {
    setGeoError('');
    onChangeOrigin({
      label: place.address || place.name,
      latitude: place.latitude,
      longitude: place.longitude,
      source: 'geocoder',
    });
    setDialogOpen(false);
    setAddressQuery('');
    setSuggestions([]);
  };

  const originKindLabel =
    origin.source === 'geolocation'
      ? text('GPS trình duyệt', 'Browser GPS')
      : origin.source === 'geocoder'
        ? text('Địa chỉ đã chọn', 'Selected address')
        : text('Tâm thành phố', 'City center');

  return (
    <>
      <Card
        kind="subpanel"
        aria-label={text('Vị trí tìm gợi ý gần đây', 'Nearby origin controls')}
        className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[var(--color-heading)]">
              <Icon name="pin" size={16} className="shrink-0 text-[var(--color-link)]" />
              <span>{text('Gần:', 'Near:')}</span>
              <span data-testid="nearby-origin-label" className="truncate">
                {origin.label}
              </span>
            </span>
            <Badge variant="neutral">{originKindLabel}</Badge>
          </div>
          {origin.source === 'geolocation' ? (
            <p className="m-0 text-[12px] text-[var(--color-text-secondary)]">
              {text(
                'Tọa độ GPS chỉ xử lý trên trình duyệt và không gửi lên máy chủ. Khoảng cách tính theo đường chim bay.',
                'GPS coordinates stay strictly in your browser and are never sent to the server. Distances are straight-line.',
              )}
            </p>
          ) : (
            <p className="m-0 text-[12px] text-[var(--color-text-secondary)]">
              {text(
                'Tự động mở rộng bán kính 5 → 10 → 20 → 50 km khi nhóm chưa đủ 6 địa điểm. Khoảng cách theo đường chim bay.',
                'Automatically expands radius 5 → 10 → 20 → 50 km until a group has 6 places. Straight-line distances.',
              )}
            </p>
          )}
          {geoError && (
            <p role="status" className="m-0 text-[13px] font-medium text-[var(--status-warning-fg)]">
              {geoError}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon="crosshair"
            disabled={geoBusy}
            onClick={handleUseMyLocation}
          >
            {geoBusy ? text('Đang định vị...', 'Locating...') : text('Dùng vị trí của tôi', 'Use my location')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon="compass"
            onClick={() => setDialogOpen(true)}
          >
            {text('Đổi nơi', 'Change location')}
          </Button>
        </div>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent closeLabel={text('Đóng', 'Close')}>
          <DialogHeader>
            <DialogTitle>{text('Chọn nơi bắt đầu khám phá', 'Choose starting location')}</DialogTitle>
            <DialogDescription>
              {text(
                'Chọn một tâm thành phố (lưu tên thành phố, không lưu tọa độ GPS) hoặc tìm địa chỉ cụ thể.',
                'Pick a city center (only the city key is saved, never GPS) or search a specific address.',
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="mt-4 flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <span className="text-[13px] font-semibold text-[var(--color-heading)]">
                {text('Tâm thành phố nhanh', 'City centers')}
              </span>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {NEARBY_CITY_PRESETS.map(city => {
                  const isActive =
                    origin.source === 'city' &&
                    Math.abs(origin.latitude - city.latitude) < 1e-4 &&
                    Math.abs(origin.longitude - city.longitude) < 1e-4;
                  return (
                    <Button
                      key={city.key}
                      type="button"
                      variant={isActive ? 'secondary' : 'outline'}
                      size="sm"
                      onClick={() => handleSelectCity(city)}
                      className="justify-start"
                    >
                      {locale === 'en' ? city.labelEn : city.labelVi}
                    </Button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-4">
              <span className="text-[13px] font-semibold text-[var(--color-heading)]">
                {text('Tìm theo địa chỉ', 'Search address')}
              </span>
              <Input
                type="text"
                value={addressQuery}
                onChange={e => setAddressQuery(e.target.value)}
                placeholder={text('Nhập ít nhất 3 ký tự (vd: Hồ Hoàn Kiếm, Bến Thành...)', 'Enter at least 3 characters...')}
                aria-label={text('Địa chỉ bắt đầu', 'Starting address')}
              />
              {searchLoading && (
                <span className="text-[12px] text-[var(--color-text-secondary)]">
                  {text('Đang tìm địa chỉ...', 'Searching addresses...')}
                </span>
              )}
              {searchError && (
                <p className="m-0 text-[13px] text-[var(--status-error-fg)]">{searchError}</p>
              )}
              {suggestions.length > 0 && (
                <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
                  {suggestions.map(item => (
                    <Button
                      key={item.id}
                      type="button"
                      variant="outline"
                      size="sm"
                      icon="pin"
                      onClick={() => handleSelectAddress(item)}
                      className="h-auto justify-start py-2 text-left"
                    >
                      <span className="truncate">{item.address || item.name}</span>
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
