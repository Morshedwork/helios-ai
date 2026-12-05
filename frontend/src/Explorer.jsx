import React, {useEffect, useRef, useState} from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {Box, ChevronRight, Crosshair, Globe2, Layers3, MapPin, Minus, Plus, ScanLine} from 'lucide-react';
import {
  blueMarbleAsset, blueMarbleCredit, featureQuery, loadPublicFeaturesLayer, mapLayers,
  maxMapLatitude, naturalEarthCredit, osmCredit, publicFeaturesLayer, utcDate,
} from './mapLayers';
import './explorer-detection.css';
import {studyCoordinates as cities} from './study-sites';
import {workspaceFetch} from './workspace-api';

const surveyAreas = {
  Manila: L.latLngBounds([14.5677, 120.9857], [14.5778, 120.9973]),
  Tokyo: L.latLngBounds([35.6417, 139.6475], [35.6513, 139.6590]),
};
const setagayaAerialBounds = [[35.643905237877306, 139.6527099609375], [35.64613722880241, 139.65545654296875]];
const setagayaAerialCredit = {name: 'Aerial imagery stitched from GSI tiles', url: 'https://maps.gsi.go.jp/development/ichiran.html'};
const levels = [2, 6, 12, 16, 19];
const footprintZoom = 14;
const firstViirsDate = '2018-01-05';
const localFiles = new Map();
const publicFeatureStyles = {
  building: {color: '#a0dcbd', weight: 1.1, fillOpacity: .24},
  highway: {color: '#ded6ae', weight: 1.65},
  railway: {color: '#c5b4e3', weight: 1.45, dashArray: '4 3'},
  waterway: {color: '#86cee9', weight: 2},
};

function dataset(name) {
  if (!localFiles.has(name)) {
    localFiles.set(name, fetch('/assets/' + name).then(response => {
      if (!response.ok) throw Error('Local map data unavailable.');
      return response.json();
    }).catch(error => {
      localFiles.delete(name);
      throw error;
    }));
  }
  return localFiles.get(name);
}

function setVisible(map, layer, visible) {
  if (visible) map.addLayer(layer);
  else map.removeLayer(layer);
}

function moveMap(map, {center, zoom, animate, bounds}) {
  map.stop();
  if (bounds) {
    center = bounds.getCenter();
    zoom = map.getBoundsZoom(bounds, false, map.getSize().multiplyBy(.46));
  }
  if (animate && Math.abs(map.getZoom() - zoom) <= 6 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    map.flyTo(center, zoom, {duration: .82});
  } else map.setView(center, zoom, {animate: false});
}

function buildSurveyLayers(ways, roads, buildings, paperMap, onDetect) {
  const named = new Set();
  for (const [index, [type, value, name, points]] of ways.entries()) {
    if (type === 'highway') {
      const major = ['primary', 'secondary', 'trunk'].includes(value);
      L.polyline(points, {pane: 'offlineRoads', color: major ? '#a1ac9e' : '#bbc5b7', weight: major ? 4 : 2, interactive: false}).addTo(roads);
      if (name && !named.has(name) && ['primary', 'secondary', 'tertiary'].includes(value) && named.size < 10) {
        named.add(name);
        const label = document.createElement('span');
        label.textContent = name;
        L.marker(points[Math.floor(points.length / 2)], {
          pane: 'offlineRoads', interactive: false, keyboard: false,
          icon: L.divIcon({className: 'road-name', html: label, iconSize: [110, 14], iconAnchor: [55, 7]}),
        }).addTo(roads);
      }
    } else if (type === 'railway' || type === 'waterway') {
      L.polyline(points, {pane: 'offlineRoads', color: type === 'railway' ? '#808b7d' : '#799d9c', weight: 2, interactive: false}).addTo(roads);
    } else if (type === 'building' && points.length >= 4 && points[0].every((coord, axis) => coord === points.at(-1)[axis])) {
      const style = {color: paperMap ? '#566358' : '#c0ab76', opacity: .64, weight: 1,
        fillColor: paperMap ? '#6f806e' : '#ba9a59', fillOpacity: .15};
      const polygon = L.polygon(points, {...style, bubblingMouseEvents: false}).addTo(buildings);
      polygon.on('mouseover', () => polygon.setStyle({color: paperMap ? '#1f3b2b' : '#ffd286', opacity: 1, weight: 2, fillOpacity: .38}));
      polygon.on('mouseout', () => polygon.setStyle(style));
      polygon.on('click', () => onDetect(index));
    }
  }
}

function featureStatus(result, query) {
  if (!query) return 'Zoom in to load public map features.';
  if (!result) return 'Load buildings, roads, railways and waterways for this view.';
  switch (result.status) {
    case 'loading': return 'Loading public map features…';
    case 'zoom': return 'Zoom in to load public map features for a smaller area.';
    case 'error': return 'Public map features are unavailable. Try again.';
    default: {
      const message = result.count === 0 ? 'No public map features were found in this view'
        : `Showing ${result.count.toLocaleString()} public ${result.count === 1 ? 'feature' : 'features'}`;
      const cache = result.status === 'cached' ? ' (cached)' : result.status === 'stale' ? ' (stale cache)' : '';
      const storage = result.storage === 'firestore' ? ' Loaded from Firestore.' : '';
      const partial = result.partial ? ' Coverage is partial.' : '';
      return message + cache + '.' + storage + partial;
    }
  }
}

export default function Explorer({property, onCity, onDetect, issue, busy, showEarth = false, focusRoof = false, fixedSite = false, expanded = false, viewRequest, mapOverlay}) {
  const {city, coordinates, footprint_id: footprintId, roof_outline: roofOutline} = property;
  const [latitude, longitude] = coordinates;
  const earth = {center: coordinates, zoom: levels[0]};
  const detected = footprintId != null;
  const host = useRef(null);
  const mapRef = useRef(null);
  const context = useRef(null);
  const backdrop = useRef(null);
  const pendingView = useRef(null);
  const localAerial = useRef(null);
  const selectedFootprint = useRef(null);
  const previousLocation = useRef(null);
  const [source, setSource] = useState(fixedSite && city === 'Tokyo' ? 'gsi' : showEarth ? 'blueMarble' : 'streets');
  const [date, setDate] = useState(() => utcDate(3));
  const [viewport, setViewport] = useState({center: coordinates, zoom: 17});
  const [boundary, setBoundary] = useState(true);
  const [inspected, setInspected] = useState(false);
  const [identifying, setIdentifying] = useState(false), [identifyError,setIdentifyError] = useState('');
  const identification = useRef(null);
  const [ways, setWays] = useState({city: null, error: false});
  const [tileIssue, setTileIssue] = useState('');
  const [featureLayer, setFeatureLayer] = useState(publicFeaturesLayer);
  const [featureRequest, setFeatureRequest] = useState(null);
  const [featureResult, setFeatureResult] = useState(null);
  const layer = mapLayers[source];
  const query = viewport.bounds && viewport.zoom >= featureLayer.minZoom ? featureQuery(viewport.bounds, featureLayer.maxSpan) : null;
  const activeFeatureRequest = featureRequest?.query === query ? featureRequest : null;
  const activeFeatureResult = activeFeatureRequest && featureResult?.request === activeFeatureRequest ? featureResult : null;
  const featuresActive = activeFeatureRequest && !['error', 'zoom'].includes(activeFeatureResult?.status);
  context.current = {city, coordinates, roofOutline, boundary, onCity, onDetect, busy, showEarth, source, fixedSite, inspectOutline};

  useEffect(() => {
    const initial = showEarth && !fixedSite ? earth : {center: coordinates, zoom: (focusRoof || fixedSite) && detected ? 19 : 17};
    const map = L.map(host.current, {
      ...initial,
      minZoom: 2,
      maxZoom: 21,
      maxBounds: [[-maxMapLatitude, -540], [maxMapLatitude, 540]],
      maxBoundsViscosity: 1,
      worldCopyJump: true,
      zoomControl: false,
      zoomAnimation: false,
      attributionControl: false,
      scrollWheelZoom: expanded,
      preferCanvas: true,
    });
    mapRef.current = map;
    for (const [name, zIndex] of [['offlineWorld', 180], ['earthMosaic', 185], ['offlineRoads', 190], ['localAerial', 195], ['publicFeatures', 390], ['selectedRoof', 430]]) {
      map.createPane(name).style.zIndex = zIndex;
    }
    map.getPane('publicFeatures').style.pointerEvents = 'none';

    let disposed = false;
    const world = L.layerGroup().addTo(map);
    dataset('world.geojson').then(data => {
      if (disposed) return;
      L.geoJSON(data, {
        pane: 'offlineWorld', interactive: false,
        style: {color: '#a8b1a4', weight: .8, fillColor: '#e0e5da', fillOpacity: 1},
      }).addTo(world);
    }).catch(() => {});

    backdrop.current = L.layerGroup([-360, 0, 360].map(offset =>
      L.imageOverlay(blueMarbleAsset, [[-maxMapLatitude, offset - 180], [maxMapLatitude, offset + 180]], {
        pane: 'earthMosaic', alt: 'NASA Blue Marble global mosaic',
      })
    ));
    localAerial.current = L.imageOverlay('/assets/setagaya-gsi-aerial.jpg', setagayaAerialBounds, {
      pane: 'localAerial', alt: 'Bundled GSI aerial photo of Setagaya, Tokyo',
    });

    const cityMarkers = L.layerGroup();
    const mapCities = fixedSite ? {Tokyo: cities.Tokyo} : cities;
    for (const [name, point] of Object.entries(mapCities)) {
      const marker = L.marker(point, {
        icon: L.divIcon({className: 'atlas-city-marker', html: '<span></span>', iconSize: [14, 14], iconAnchor: [7, 7]}),
        title: name,
      }).bindTooltip(name, {permanent: true, direction: 'right', className: 'city-pin'}).addTo(cityMarkers);
      marker.on('click', () => {
        if (context.current.busy) return;
        if (name !== context.current.city) context.current.onCity?.(name);
        else map.flyTo(context.current.coordinates, Math.min(12, map.getMaxZoom()), {duration: .7});
      });
    }
    const update = () => {
      const zoom = map.getZoom();
      setViewport({zoom, center: map.wrapLatLng(map.getCenter()), bounds: map.getBounds()});
      setVisible(map, cityMarkers, zoom < footprintZoom);
    };
    map.on('moveend zoomend resize', update);
    update();
    L.control.scale({imperial: false, position: 'bottomleft'}).addTo(map);
    const resize = new ResizeObserver(() => {
      if (!disposed) map.invalidateSize({pan: false});
    });
    resize.observe(host.current);
    return () => {
      disposed = true;
      resize.disconnect();
      map.off('moveend zoomend resize', update);
      map.stop();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const request = new AbortController();
    loadPublicFeaturesLayer(request.signal).then(next => {
      if (!request.signal.aborted) setFeatureLayer(next);
    }).catch(() => {});
    return () => request.abort();
  }, []);

  useEffect(() => {
    setFeatureRequest(request => request?.query === query ? request : null);
  }, [query]);

  useEffect(() => {
    if (!activeFeatureRequest) return;
    const map = mapRef.current;
    const controller = new AbortController();
    const longitude = map.getCenter().lng;
    let overlay;
    setFeatureResult({request: activeFeatureRequest, status: 'loading'});

    async function load() {
      try {
        const response = await workspaceFetch('/api/map/features?' + activeFeatureRequest.query, {signal: controller.signal});
        if (response.status === 422) {
          if (!controller.signal.aborted) setFeatureResult({request: activeFeatureRequest, status: 'zoom'});
          return;
        }
        if (!response.ok) throw Error('Public map features unavailable.');
        const collection = await response.json();
        if (controller.signal.aborted) return;

        overlay = L.geoJSON(collection, {
          pane: 'publicFeatures', interactive: false,
          style: feature => publicFeatureStyles[feature.properties.kind],
          coordsToLatLng: ([lon, lat]) => L.latLng(lat, lon + 360 * Math.round((longitude - lon) / 360)),
        }).addTo(map);
        setFeatureResult({
          request: activeFeatureRequest, status: collection.status, count: collection.features.length,
          storage: collection.storage, partial: collection.partial,
        });
      } catch {
        if (!controller.signal.aborted) setFeatureResult({request: activeFeatureRequest, status: 'error'});
      }
    }

    load();
    return () => {
      controller.abort();
      overlay?.remove();
    };
  }, [activeFeatureRequest]);

  const imageDate = source === 'viirs' ? date : undefined;
  useEffect(() => {
    const map = mapRef.current;
    const requested = pendingView.current;
    pendingView.current = null;
    setTileIssue('');
    map.setMaxZoom(layer.maxZoom);
    if (requested) moveMap(map, requested);
    setVisible(map, backdrop.current, source !== 'streets');
    setVisible(map, localAerial.current, fixedSite && source === 'gsi');

    const raster = L.tileLayer(layer.url, {
      maxZoom: layer.maxZoom,
      maxNativeZoom: layer.maxNativeZoom,
      minZoom: layer.minZoom ?? 2,
      ...(layer.bounds ? {bounds: layer.bounds} : {}),
      ...(imageDate ? {date: imageDate} : {}),
      referrerPolicy: 'strict-origin-when-cross-origin',
      updateWhenIdle: true,
    });
    const coverage = layer.bounds && L.latLngBounds(layer.bounds);
    let failed = false;
    const refreshCoverage = () => {
      const outsideAerialCoverage = coverage &&
        (map.getZoom() < layer.minZoom || !coverage.intersects(map.wrapLatLngBounds(map.getBounds())));
      if (outsideAerialCoverage) {
        setTileIssue('Japan aerial imagery is available at neighborhood zoom in Japan. Showing the bundled Blue Marble mosaic.');
      } else if (failed && fixedSite && source === 'gsi' && L.latLngBounds(setagayaAerialBounds).contains(map.getCenter())) {
        setTileIssue('Showing the bundled GSI aerial photo around Setagaya.');
      } else setTileIssue(failed ? layer.fallback : '');
    };
    raster.on('loading', () => { failed = false; });
    raster.on('tileerror', () => { failed = true; });
    raster.on('load', refreshCoverage);
    map.on('moveend resize', refreshCoverage);
    map.addLayer(raster);
    refreshCoverage();
    return () => {
      map.off('moveend resize', refreshCoverage);
      map.removeLayer(raster);
    };
  }, [source, imageDate, layer, fixedSite]);

  useEffect(() => {
    let disposed = false;
    const map = mapRef.current;
    const roads = L.layerGroup();
    const outlines = L.layerGroup();
    if (fixedSite && source === 'gsi') return;
    const update = () => {
      const close = map.getZoom() >= footprintZoom;
      setVisible(map, roads, close);
      setVisible(map, outlines, close);
    };
    map.on('zoomend', update);
    update();
    dataset(city.toLowerCase() + '.json').then(data => {
      if (disposed) return;
      buildSurveyLayers(data, roads, outlines, source === 'streets', index => {
        if (!context.current.busy && !context.current.fixedSite) context.current.onDetect?.({footprint_id: index});
      });
      setWays({city, error: false});
    }).catch(() => { if (!disposed) setWays({city, error: true}); });
    return () => {
      disposed = true;
      map.off('zoomend', update);
      map.removeLayer(roads);
      map.removeLayer(outlines);
    };
  }, [city, source, fixedSite]);

  useEffect(() => {
    const map = mapRef.current;
    const point = [latitude, longitude];
    const annotation = L.layerGroup();
    const outline = context.current.roofOutline;
    if (outline) {
      const shown = context.current.boundary;
      selectedFootprint.current = L.polygon(outline, {
        pane: 'selectedRoof', interactive: fixedSite, color: '#ffcf54', weight: 3, opacity: shown ? 1 : 0,
        fillColor: '#ffce45', fillOpacity: shown ? .13 : 0,
      }).addTo(annotation);
      if (fixedSite) selectedFootprint.current.on('click', event => context.current.inspectOutline([event.latlng.lat,event.latlng.lng]));
    }
    const icon = L.divIcon({
      className: 'site-pin',
      html: '<span class="pin-core"></span><b>' + (detected ? 'Mapped roof' : 'Study site') + '</b>',
      iconSize: [96, 32], iconAnchor: [14, 16],
    });
    if (!fixedSite) L.marker(point, {icon, title: 'Center on selected site', alt: 'Center on selected site'})
      .addTo(annotation).on('click', () => moveMap(map, {center: point, zoom: expanded ? 21 : 19, animate: expanded}));
    const update = () => setVisible(map, annotation, map.getZoom() >= footprintZoom);
    map.on('zoomend', update);
    update();
    const current = context.current.source;
    const locationChanged = previousLocation.current !== null;
    previousLocation.current = point;
    if (locationChanged) {
      if (fixedSite && city === 'Tokyo' && current !== 'gsi') {
        pendingView.current = {center: point, zoom: 19};
        setSource('gsi');
      } else {
        map.setView(point, Math.min((focusRoof || fixedSite) && detected ? 19 : 17, mapLayers[current].maxZoom));
      }
    }
    return () => {
      map.off('zoomend', update);
      map.removeLayer(annotation);
      selectedFootprint.current = null;
    };
  }, [city, latitude, longitude, footprintId, detected, focusRoof, fixedSite, expanded]);

  useEffect(() => {
    selectedFootprint.current?.setStyle({opacity: boundary ? 1 : 0, fillOpacity: boundary ? .13 : 0});
  }, [boundary]);

  useEffect(()=>{
    setInspected(false);setIdentifying(false);setIdentifyError('');
    return ()=>identification.current?.abort();
  },[property.id]);

  async function inspectOutline(point=coordinates) {
    if (!roofOutline?.length) return;
    identification.current?.abort();
    const controller=new AbortController();identification.current=controller;
    setIdentifying(true);setIdentifyError('');setInspected(false);
    try {
      const query=new URLSearchParams({city,latitude:String(point[0]),longitude:String(point[1])});
      const response=await fetch('/api/map/identify-roof?'+query,{signal:controller.signal});
      if(!response.ok)throw Error(response.status===404?'No mapped roof contains that point. Select the highlighted roof to try again.':'The footprint lookup could not finish. Try again.');
      const result=await response.json();
      if(result.site_id!==property.id||!Array.isArray(result.roof_outline)||result.roof_outline.length<3)throw Error('That point belongs to another building. Select the highlighted roof.');
      if(controller.signal.aborted)return;
      selectedFootprint.current?.setLatLngs(result.roof_outline);
      setBoundary(true);setInspected(true);
      selectSource('gsi', {bounds: L.latLngBounds(result.roof_outline), animate: true});
    } catch(error) {if(!controller.signal.aborted)setIdentifyError(error.message);}
    finally{if(!controller.signal.aborted)setIdentifying(false);}
  }

  useEffect(() => {
    if (!showEarth || fixedSite) return;
    if (context.current.source === 'blueMarble') mapRef.current.setView(earth.center, earth.zoom);
    else {
      pendingView.current = earth;
      setSource('blueMarble');
    }
  }, [showEarth, fixedSite]);

  function selectSource(next, view) {
    const map = mapRef.current;
    if (source === next) {
      if (view) moveMap(map, view);
      return;
    }
    pendingView.current = view ?? null;
    setSource(next);
  }

  function fly(index) {
    if (index === 0) selectSource('blueMarble', earth);
    else {
      const zoom = expanded && index === 4 ? 21 : levels[index];
      const hasCoverage = !layer.bounds || L.latLngBounds(layer.bounds).contains(coordinates);
      const next = zoom > layer.maxZoom || (layer.minZoom && zoom < layer.minZoom) || !hasCoverage ? 'streets' : source;
      selectSource(next, {center: coordinates, zoom});
    }
  }

  useEffect(() => {
    if (!viewRequest) return;
    if (viewRequest.target === 'earth') selectSource('blueMarble', earth);
    else selectSource('gsi', {center: coordinates, zoom: viewRequest.target === 'roof' ? 21 : 16, animate: true});
  }, [viewRequest]);

  const zoom = viewport.zoom;
  const waysReady = ways.city === city && !ways.error;
  const insideSurvey = surveyAreas[city].contains(viewport.center);
  const canDetect = waysReady && !busy && zoom >= footprintZoom && insideSurvey;
  const credits = [...layer.credits];
  if (fixedSite && source === 'gsi') credits.push(setagayaAerialCredit);
  if (source === 'streets' && tileIssue) credits.push(naturalEarthCredit);
  if (source !== 'streets' && !credits.includes(blueMarbleCredit)) credits.push(blueMarbleCredit);
  if (source !== 'streets' && zoom >= footprintZoom) credits.push(osmCredit);
  if (activeFeatureResult?.count > 0) credits.push(...featureLayer.credits);
  const uniqueCredits = [...new Map(credits.map(credit => [credit.name, credit])).values()];

  let surveyMessage = 'Rooftop surveys cover the mapped study areas in Manila and Tokyo.';
  if (fixedSite) surveyMessage = 'Setagaya House · mapped residential footprint';
  else if (busy) surveyMessage = 'Analyzing rooftop…';
  else if (zoom >= footprintZoom && insideSurvey) {
    surveyMessage = waysReady ? 'Select a building outline or detect the roof nearest the map center.'
      : ways.city === city ? 'Local building outlines are unavailable.' : 'Loading local building outlines…';
  }

  return <div className="map-card panel">
    <div className="panel-head map-panel-heading">
      <div className="panel-title"><Globe2/>{fixedSite ? 'Tokyo rooftop map' : 'Earth map'}</div>
      <div className="map-picker">
        <label><Layers3 size={14} aria-hidden="true"/><select aria-label="Map layer" value={source} onChange={event => selectSource(event.target.value)}>
          {Object.entries(mapLayers).map(([id, option]) => <option key={id} value={id}>{option.name}</option>)}
        </select></label>
        {fixedSite ? <span className="map-site-location"><MapPin size={14} aria-hidden="true"/>Setagaya, Tokyo</span>
          : <label><MapPin size={14} aria-hidden="true"/><select aria-label="Map city" value={city} disabled={busy} onChange={event => onCity(event.target.value)}><option>Manila</option><option>Tokyo</option></select></label>}
      </div>
    </div>
    {source === 'viirs' && <label className="map-imagery-date">Imagery date (UTC)
      <input aria-label="Satellite imagery date" type="date" min={firstViirsDate} max={utcDate()} value={date} onChange={event => {
        if (event.target.validity.valid && event.target.value) setDate(event.target.value);
      }}/>
    </label>}
    <div className="map-frame">
      <div ref={host} className="leaflet-host" aria-label="Interactive Earth map"/>
      {mapOverlay && zoom >= footprintZoom && mapOverlay}
      {!fixedSite && zoom >= footprintZoom && <button className="map-tag map-detect-button" disabled={!canDetect} onClick={() => {
        const center = mapRef.current.wrapLatLng(mapRef.current.getCenter());
        onDetect({latitude: center.lat, longitude: center.lng});
      }}><ScanLine size={14} aria-hidden="true"/>Detect nearest rooftop</button>}
      {!fixedSite && canDetect && <Crosshair size={18} className="map-detection-crosshair" aria-hidden="true"/>}
      <div className="map-buttons">
        <button title="Zoom in" aria-label="Zoom in" disabled={zoom >= layer.maxZoom} onClick={() => mapRef.current.zoomIn()}><Plus/></button>
        <button title="Zoom out" aria-label="Zoom out" disabled={zoom <= earth.zoom} onClick={() => mapRef.current.zoomOut()}><Minus/></button>
        <button title="Center on rooftop" aria-label="Center on rooftop" onClick={() => fly(4)}><Crosshair/></button>
      </div>
      {detected && zoom >= footprintZoom && <button className={'layer-button ' + (boundary ? 'on' : '')} aria-pressed={boundary} onClick={() => setBoundary(!boundary)}><Layers3 size={13}/>Detected footprint</button>}
    </div>
    {fixedSite && roofOutline?.length > 0 && <div className="roof-inspection-strip">
      <div><span className="roof-outline-key" aria-hidden="true"/><span><strong>{property.name}</strong><small>OpenStreetMap outline · {property.footprint_area_m2.toLocaleString('en-US', {maximumFractionDigits: 1})} m²</small></span></div>
      {inspected ? <a className="gold-action" href="#assessment?stage=roof"><Box size={14}/>Open 3D roof<ChevronRight size={14}/></a>
        : <button type="button" className="small-outline" disabled={identifying} onClick={()=>inspectOutline()}><ScanLine size={14}/>{identifying?'Checking footprint…':'Inspect mapped outline'}</button>}
      {identifyError&&<p role="alert" className="map-detection-error">{identifyError}</p>}
    </div>}
    <div className="map-source-info">
      {(layer.description || tileIssue) && <p>{tileIssue || layer.description}</p>}
      <span className="map-source-credit">{uniqueCredits.map(({name, url}, index) => <React.Fragment key={name}>{index > 0 && ' · '}<a href={url} target="_blank" rel="noreferrer">{name}</a></React.Fragment>)}</span>
    </div>
    <div className="map-public-data">
      <button type="button" aria-pressed={!!featuresActive} disabled={!query} onClick={() => {
        setFeatureRequest(featuresActive ? null : {query});
      }}><Layers3 size={14} aria-hidden="true"/>{featureLayer.name}</button>
      <p role="status">{featureStatus(activeFeatureResult, query)}</p>
    </div>
    {!expanded && !fixedSite && <p className="map-detection-hint">{surveyMessage}</p>}
    {issue && <p className="map-detection-error" role="alert">{issue}</p>}
    <div className="map-crumbs">
      {['Earth', property.country, city, property.neighborhood, 'Rooftop'].map((name, index) => <React.Fragment key={index}>
        {index > 0 && <ChevronRight size={12}/>}
        <button onClick={() => fly(index)} className={zoom >= levels[index] && (index === 4 || zoom < levels[index + 1]) ? 'selected' : ''}>{name}</button>
      </React.Fragment>)}
    </div>
  </div>;
}
