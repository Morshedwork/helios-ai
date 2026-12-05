import React, {useEffect, useRef} from 'react';
import {ArrowLeft, ArrowUpRight} from 'lucide-react';
import {drawSpacecraft} from './spacecraft';
import './workspace-models.css';

const modelOptions = [
  {
    id: 'house',
    title: 'Setagaya house',
    source: 'Tokyo · LiDAR roof survey',
    description: 'Rotate the surveyed roof, inspect its solar panels, and see how generation changes by hour.',
    href: '#map?view=3d',
    asset: '/assets/setagaya-plateau.json',
  },
  {
    id: 'neighborhood',
    title: 'Setagaya neighborhood',
    source: 'Tokyo · Project PLATEAU',
    description: 'Explore the buildings around the house and inspect individual rooftops in context.',
    href: '#map?view=neighborhood',
    asset: '/assets/setagaya-block.json',
  },
  {
    id: 'spacecraft',
    title: 'Helios spacecraft',
    source: 'Engineering visualization',
    description: 'Inspect the conceptual satellite and its orbit above Earth.',
    href: '#spacecraft',
  },
];

const angle = Math.PI * .19;
const cosine = Math.cos(angle), sine = Math.sin(angle);

function project([east, north, height]) {
  const front = east * sine - north * cosine;
  return {x: east * cosine + north * sine, y: front * .56 - height * .83, depth: front * .83 + height * .56};
}

function houseSurfaces(model) {
  return model.surfaces.filter(surface => surface.kind !== 'ground').map(surface => ({
    vertices: surface.vertices,
    color: surface.kind === 'roof' ? '#6c8e77' : '#e0e8dc',
  }));
}

function neighborhoodSurfaces(model) {
  return model.buildings.flatMap(building => {
    const {footprint, eave_m: eave, ground_m: ground, roof, id} = building;
    const [east, north] = footprint[0];
    if (Math.hypot(east, north) > 45) return [];
    const selected = id === model.selected_id;
    const walls = footprint.map(([x, y], index) => {
      const next = (index + 1) % footprint.length;
      const [nx, ny] = footprint[next];
      return {vertices: [[x, y, ground], [nx, ny, ground], [nx, ny, eave[next]], [x, y, eave[index]]], color: selected ? '#d2e4cc' : '#b6c4b7'};
    });
    const roofs = roof.triangles.map(triangle => ({
      vertices: triangle.map(index => roof.vertices[index]),
      color: selected ? '#3d7156' : roof.color || '#9aaea0',
    }));
    return walls.concat(roofs);
  });
}

function drawBuildings(ctx, width, height, polygons, extent) {
  const scale = Math.min(width * .88, height * .97) / extent;
  const point = ({x, y}) => [width * .5 + x * scale, height * .63 + y * scale];
  const faces = polygons.map(({vertices, color}) => {
    const points = vertices.map(project);
    return {points, color, depth: points.reduce((total, vertex) => total + vertex.depth, 0) / points.length};
  }).sort((a, b) => a.depth - b.depth);

  ctx.lineJoin = 'round';
  ctx.lineWidth = extent < 30 ? 1.1 : .6;
  for (const {points, color} of faces) {
    if (points.length < 3) continue;
    ctx.beginPath();
    ctx.moveTo(...point(points[0]));
    points.slice(1).forEach(vertex => ctx.lineTo(...point(vertex)));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#32483b66';
    ctx.stroke();
  }
}

function ModelPreview({option}) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const controller = new AbortController();
    let polygons;

    function render() {
      const {width, height} = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const pixelRatio = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

      if (option.id === 'spacecraft') {
        drawSpacecraft(ctx, {x: width * .5, y: height * .52, scale: Math.min(width / 148, height / 92), yaw: .62, pitch: -.34, roll: .42, tracking: .42});
      } else if (polygons?.length) {
        drawBuildings(ctx, width, height, polygons, option.id === 'house' ? 19 : 64);
      }
    }

    const observer = new ResizeObserver(render);
    observer.observe(canvas);
    render();
    if (option.asset) {
      fetch(option.asset, {signal: controller.signal}).then(response => {
        if (!response.ok) throw new Error('Preview unavailable');
        return response.json();
      }).then(model => {
        if (controller.signal.aborted) return;
        polygons = option.id === 'house' ? houseSurfaces(model) : neighborhoodSurfaces(model);
        if (polygons.length) canvas.dataset.rendered = 'true';
        render();
      }).catch(() => {});
    }
    return () => {
      controller.abort();
      observer.disconnect();
    };
  }, [option]);

  return <div className="wm-preview" data-preview={option.id} aria-hidden="true"><canvas ref={ref}/></div>;
}

export default function WorkspaceModels() {
  return <main className="workspace-models" aria-labelledby="wm-title">
    <header className="wm-heading">
      <a className="wm-back" href="#dashboard"><ArrowLeft size={15} aria-hidden="true"/>Back to dashboard</a>
      <h1 id="wm-title">3D models</h1>
      <p>Choose a model to explore from roof level to orbit.</p>
    </header>
    <ul className="wm-grid" aria-label="Available 3D models">
      {modelOptions.map(option => <li key={option.id}>
        <a href={option.href} className="wm-card" aria-label={`Open ${option.title}`}>
          <ModelPreview option={option}/>
          <div className="wm-card-body">
            <p className="wm-source">{option.source}</p>
            <h2>{option.title}</h2>
            <p className="wm-description">{option.description}</p>
            <span className="wm-open">Open model <ArrowUpRight size={15} aria-hidden="true"/></span>
          </div>
        </a>
      </li>)}
    </ul>
  </main>;
}
