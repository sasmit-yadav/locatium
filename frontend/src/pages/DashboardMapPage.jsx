import { useT } from '../i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { TopNavigation } from '../layout/TopNavigation';
import { BottomStatusBar } from '../layout/BottomStatusBar';
import { LeftNavigationRail } from '../panels/LeftNavigationRail';
import { LeftSidebar } from '../panels/LeftSidebar';
import { IntelligencePanel } from '../panels/IntelligencePanel';
import { MapLibreMapView } from '../components/MapLibreMapView';
import { MapErrorBoundary } from '../components/MapErrorBoundary';
import { MapToolbar } from '../map/MapToolbar';
import { CommandPalette } from '../components/CommandPalette';
import { IdentifyPanel } from '../components/IdentifyPanel';
import { NearbyFacilityFinder } from '../components/NearbyFacilityFinder';
import { ZoneFacilitiesPanel } from '../components/ZoneFacilitiesPanel';
import { IconButton } from '../components/ui/IconButton';
import { useDashboardStore } from '../stores/useDashboardStore';
import { loginDemo } from '../services/auth';
import { getSnapshot } from '../services/portal';
import { postIdentifyBatch } from '../services/mapsIdentify';
import { AskLocatiumWidget } from '../components/AskLocatiumWidget';
import { WelcomeScreen } from '../components/home/WelcomeScreen';
import { MapLegend } from '../components/MapLegend';
import { AccountDialog } from '../components/account/AccountDialog';
import { TileStatusOverlay } from '../components/TileStatusOverlay';
import { DATA_LAYERS } from '../config/layers';

/**
 * The identify payload already carries the administrative boundaries under the click.
 * Reading them beats labelling every pin "Haryana", which is true of the whole state
 * and so tells the user nothing.
 *
 * Hits arrive as `layers[].hits[].attributes`; `village_boundary` and `tehsil_boundary`
 * repeat the district name, so prefer the layer that owns each field and fall back to
 * any hit that carries it.
 */
const DISTRICT_FIELDS = ['n_d_name', 'district', 'dist_name', 'distname'];
const TEHSIL_FIELDS = ['n_t_name', 'tehsil', 'tehsil_name', 'subdivision'];

function cleanAttribute(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed !== '—' && trimmed !== '#N/A' ? trimmed : null;
}

function findAttribute(layers, fields, preferredLayerId) {
  const hits = (layers || []).flatMap((layer) => layer.hits || layer.features || layer.results || []);
  const ordered = preferredLayerId
    ? [...hits.filter((h) => h.layerId === preferredLayerId), ...hits.filter((h) => h.layerId !== preferredLayerId)]
    : hits;
  for (const hit of ordered) {
    const attrs = hit.attributes || hit.properties || hit;
    for (const field of fields) {
      const value = cleanAttribute(attrs?.[field]);
      if (value) return value;
    }
  }
  return null;
}

export function DashboardMapPage() {
  const t = useT();
  const basemapId = useDashboardStore((s) => s.basemapId);
  const visibility = useDashboardStore((s) => s.visibility);
  const goToRequest = useDashboardStore((s) => s.goToRequest);
  const leftCollapsed = useDashboardStore((s) => s.leftCollapsed);
  const rightCollapsed = useDashboardStore((s) => s.rightCollapsed);
  const selectedFeature = useDashboardStore((s) => s.selectedFeature);
  const selectedLocation = useDashboardStore((s) => s.selectedLocation);
  const view = useDashboardStore((s) => s.view);
  const setView = useDashboardStore((s) => s.setView);
  const setCursor = useDashboardStore((s) => s.setCursor);
  const setTileStatus = useDashboardStore((s) => s.setTileStatus);
  const tileStatus = useDashboardStore((s) => s.tileStatus);
  const setMapInstance = useDashboardStore((s) => s.setMapInstance);
  const setSelectedLocation = useDashboardStore((s) => s.setSelectedLocation);
  const flyTo = useDashboardStore((s) => s.flyTo);
  const toggleLeft = useDashboardStore((s) => s.toggleLeft);
  const toggleRight = useDashboardStore((s) => s.toggleRight);
  const toggleLayer = useDashboardStore((s) => s.toggleLayer);
  const investorHighlights = useDashboardStore((s) => s.investorHighlights);
  const analysisOverlay = useDashboardStore((s) => s.analysisOverlay);
  const facilityOverlay = useDashboardStore((s) => s.facilityOverlay);
  const setFacilityOverlay = useDashboardStore((s) => s.setFacilityOverlay);

  const [identify, setIdentify] = useState({
    open: false,
    loading: false,
    error: '',
    skip: false,
    skipMessage: '',
    lng: null,
    lat: null,
    layers: [],
  });
  const [facilityFinderOpen, setFacilityFinderOpen] = useState(false);
  const [zoneFacilities, setZoneFacilities] = useState({ open: false, zoneId: null, zoneName: '', lng: null, lat: null });

  useEffect(() => {
    function onOpenFinder() {
      setZoneFacilities({ open: false, zoneId: null, zoneName: '', lng: null, lat: null });
      setFacilityFinderOpen(true);
    }
    window.addEventListener('locatium:open-facility-finder', onOpenFinder);
    return () => window.removeEventListener('locatium:open-facility-finder', onOpenFinder);
  }, []);

  const handleShowNearbyFacilities = useCallback((zone) => {
    setIdentify((prev) => ({ ...prev, open: false }));
    setFacilityFinderOpen(false);
    setZoneFacilities({
      open: true,
      zoneId: zone?.id != null ? String(zone.id) : null,
      zoneName: zone?.name || 'Selected zone',
      lng: zone?.lng ?? null,
      lat: zone?.lat ?? null,
    });
  }, []);

  useEffect(() => {
    (async () => {
      try {
        await loginDemo();
      } catch (err) {
        console.info('[DashboardPage] Demo login unavailable:', err.message);
      }
    })();

    const params = new URLSearchParams(window.location.search);
    const shareToken = params.get('share');
    if (!shareToken) return;

    (async () => {
      try {
        const snapshot = await getSnapshot(shareToken);
        const newUrl = `${window.location.protocol}//${window.location.host}${window.location.pathname}`;
        window.history.replaceState({ path: newUrl }, '', newUrl);

        if (Array.isArray(snapshot.activeLayers)) {
          const activeSet = new Set(snapshot.activeLayers);
          Object.keys(visibility).forEach((layerId) => {
            const shouldBeVisible = activeSet.has(layerId);
            if (Boolean(visibility[layerId]?.visible) !== shouldBeVisible) {
              toggleLayer(layerId, shouldBeVisible);
            }
          });
        }

        flyTo({
          lng: snapshot.centerLng,
          lat: snapshot.centerLat,
          zoom: snapshot.zoom,
          name: 'Shared view',
          type: 'Spatial snapshot',
          feature: snapshot.selectedZoneId
            ? {
                investorZoneId: snapshot.selectedZoneId,
                tableId: snapshot.selectedZoneId.split(':')[0],
                featureId: snapshot.selectedZoneId.split(':')[1],
              }
            : null,
        });
      } catch (err) {
        console.error('[DashboardPage] Failed to load shared view:', err.message);
      }
    })();
  }, [flyTo, toggleLayer, visibility]);

  const handleSearchSelect = useCallback(
    (item) =>
      flyTo({
        lng: item.lng,
        lat: item.lat,
        zoom: item.zoom || 12,
        name: item.label,
        type: item.type,
        feature: item.feature,
      }),
    [flyTo]
  );

  const handleIdentifyContext = useCallback(
    async (ctx) => {
      if (ctx.kind === 'skip') {
        setIdentify({
          open: true,
          loading: false,
          error: '',
          skip: true,
          skipMessage: 'Turn on a layer to inspect features at this point.',
          lng: null,
          lat: null,
          layers: [],
        });
        return;
      }
      if (ctx.kind !== 'identify') return;

      setSelectedLocation({
        name: 'Selected analysis point',
        district: 'Haryana',
        tehsil: 'Map selection',
        landType: 'Interactive point',
        area: `${ctx.visibleLayerIds.length} active layers`,
        lng: ctx.lng,
        lat: ctx.lat,
        zoom: 13,
      });

      setIdentify({
        open: true,
        loading: true,
        error: '',
        skip: false,
        skipMessage: '',
        lng: ctx.lng,
        lat: ctx.lat,
        layers: [],
      });

      try {
        // Static (PMTiles) layers were identified in the browser; the API skips those tables
        // and their hits are merged into the matching category.
        const staticLayers = ctx.staticLayers || [];
        const json = await postIdentifyBatch({
          lng: ctx.lng,
          lat: ctx.lat,
          extent4326: ctx.extent4326,
          width: ctx.width,
          height: ctx.height,
          dpi: ctx.dpi,
          layerKeys: ctx.visibleLayerIds,
          excludeTables: ctx.staticTables || [],
        });
        const layers = (json.layers || json.results || []).map((layer) => {
          const extra = staticLayers.find((s) => s.layerKey === layer.layerKey);
          if (!extra || !extra.hits.length) return layer;
          const hits = [...(layer.hits || []), ...extra.hits];
          return { ...layer, ok: true, hits, rawResultCount: hits.length };
        });
        setIdentify((prev) => ({ ...prev, loading: false, layers }));

        const district = findAttribute(layers, DISTRICT_FIELDS, 'district_boundary');
        const tehsil = findAttribute(layers, TEHSIL_FIELDS, 'tehsil_boundary');
        if (district || tehsil) {
          setSelectedLocation({
            name: 'Selected analysis point',
            district: district || 'Haryana',
            tehsil: tehsil || 'Map selection',
            landType: 'Interactive point',
            area: `${ctx.visibleLayerIds.length} active layers`,
            lng: ctx.lng,
            lat: ctx.lat,
            zoom: 13,
          });
        }
      } catch (err) {
        setIdentify((prev) => ({
          ...prev,
          loading: false,
          error: err.message || "Couldn't inspect this location — check your connection and retry.",
        }));
      }
    },
    [setSelectedLocation]
  );

  const layerLabels = Object.fromEntries(DATA_LAYERS.map((l) => [l.id, l.label]));

  const highlightFeature =
    selectedFeature ||
    (selectedLocation?.lng != null && selectedLocation?.lat != null
      ? { lng: selectedLocation.lng, lat: selectedLocation.lat, center: { lng: selectedLocation.lng, lat: selectedLocation.lat } }
      : null);

  // The blue pin on the map: where "nearby facilities" searches from when it exists.
  const pinLng = highlightFeature?.center?.lng ?? highlightFeature?.lng;
  const pinLat = highlightFeature?.center?.lat ?? highlightFeature?.lat;
  const facilityPin = useMemo(
    () => (typeof pinLng === 'number' && typeof pinLat === 'number' ? { lng: pinLng, lat: pinLat } : null),
    [pinLng, pinLat]
  );

  const handleFacilityClick = useCallback(
    (key) => {
      const overlay = useDashboardStore.getState().facilityOverlay;
      if (overlay) setFacilityOverlay({ ...overlay, focusedKey: key });
    },
    [setFacilityOverlay]
  );

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden bg-ds-surface-base font-ui text-ds-text-primary">
      <TopNavigation onSearchSelect={handleSearchSelect} />
      <div className="relative flex min-h-0 flex-1">
        <div className={rightCollapsed ? 'contents' : 'contents max-xl:invisible'}>
          <LeftNavigationRail />
        </div>
        <LeftSidebar />

        <main className="relative min-w-0 flex-1 overflow-hidden bg-ds-surface-sunken">
          <MapErrorBoundary>
            <MapLibreMapView
              basemapId={basemapId}
              visibility={visibility}
              onIdentifyContext={handleIdentifyContext}
              onViewChange={setView}
              onCursorChange={setCursor}
              onTileStatusChange={setTileStatus}
              goToRequest={goToRequest}
              onMapReady={setMapInstance}
              highlightFeature={highlightFeature}
              investorHighlights={investorHighlights}
              analysisOverlay={analysisOverlay}
              facilityOverlay={facilityOverlay}
              onFacilityClick={handleFacilityClick}
            />
          </MapErrorBoundary>

          <div className={rightCollapsed ? 'contents' : 'contents max-xl:invisible'}>
          <TileStatusOverlay
            loading={tileStatus.loading}
            error={tileStatus.error}
            onDismissError={() => setTileStatus({ error: null })}
          />
          <MapLegend
            visibility={visibility}
            identifyOpen={identify.open}
            panelOpen={facilityFinderOpen || zoneFacilities.open}
          />

          <div className="pointer-events-none absolute inset-0 z-ds-map-controls">
            <div className="pointer-events-auto absolute left-ds-4 top-ds-4 z-ds-map-controls flex gap-ds-1 rounded-ds-md border border-ds-border bg-ds-surface-raised p-ds-1 shadow-ds-sm">
              <IconButton
                icon={leftCollapsed ? PanelLeftOpen : PanelLeftClose}
                tooltip={leftCollapsed ? t('detail.ShowLeftPanel') : t('detail.HideLeftPanel')}
                onClick={toggleLeft}
              />
              <IconButton
                icon={rightCollapsed ? PanelRightOpen : PanelRightClose}
                tooltip={rightCollapsed ? t('detail.ShowInspector') : t('detail.HideInspector')}
                onClick={toggleRight}
              />
            </div>
            <MapToolbar />
          </div>
          </div>

          <IdentifyPanel
            open={identify.open}
            loading={identify.loading}
            error={identify.error}
            skip={identify.skip}
            skipMessage={identify.skipMessage}
            lng={identify.lng}
            lat={identify.lat}
            layers={identify.layers}
            layerLabels={layerLabels}
            onClose={() => setIdentify((prev) => ({ ...prev, open: false }))}
            onShowNearbyFacilities={handleShowNearbyFacilities}
          />

          <NearbyFacilityFinder
            open={facilityFinderOpen}
            onClose={() => setFacilityFinderOpen(false)}
            currentView={view}
            pin={facilityPin}
          />

          <ZoneFacilitiesPanel
            open={zoneFacilities.open}
            zoneId={zoneFacilities.zoneId}
            zoneName={zoneFacilities.zoneName}
            lng={zoneFacilities.lng}
            lat={zoneFacilities.lat}
            onClose={() => setZoneFacilities({ open: false, zoneId: null, zoneName: '', lng: null, lat: null })}
          />
        </main>

        <IntelligencePanel />
      </div>
      <BottomStatusBar />
      <CommandPalette />
      <AskLocatiumWidget />
      <WelcomeScreen />
      <AccountDialog />
    </div>
  );
}
