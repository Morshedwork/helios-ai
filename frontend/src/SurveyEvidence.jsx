import React from 'react';
import './survey-evidence.css';

const display = (value, digits=1) => Number(value).toLocaleString('en-US',{maximumFractionDigits:digits});

export function SurveyLayers({model,panels,points,onPanels,onPoints,architecture,onArchitecture,neighborhood,onNeighborhood}) {
  if(!model?.panel_layout) return null;
  return <fieldset className="survey-layer-options"><legend>Model layers</legend>
    <label><input type="checkbox" checked={panels} onChange={event=>onPanels(event.target.checked)}/>Proposed panels</label>
    {model.roof_fit?.points_enu_m?.length>0&&<label><input type="checkbox" checked={points} onChange={event=>onPoints(event.target.checked)}/>LiDAR points</label>}
    {model.surveyed_roof&&onArchitecture&&<label><input type="checkbox" checked={architecture} onChange={event=>onArchitecture(event.target.checked)}/>Modeled finishes</label>}
    {model.surveyed_roof&&onNeighborhood&&<label><input type="checkbox" checked={neighborhood} onChange={event=>onNeighborhood(event.target.checked)}/>Neighborhood</label>}
  </fieldset>;
}

export function SurveyEvidence({model}) {
  if(!model)return null;
  const fit=model.roof_fit;
  return <div className="survey-measurements">
    {fit&&<><p><strong>{display(fit.facet_count,0)} roof planes</strong> fitted to {display(fit.roof_returns,0)} airborne laser returns.</p>
      {Number.isFinite(fit.p95_vertical_residual_m)&&<p>95% of {display(fit.validation_returns,0)} withheld points were within <strong>{display(fit.p95_vertical_residual_m*100,1)} cm</strong> vertically of the fitted roof.</p>}</>}
    {model.surveyed_roof&&<p>The survey defines the house shape. Cladding, windows, roof finishes and planting are architectural illustrations.</p>}
    {Number.isFinite(model.footprint_iou)&&<p>Mapped outlines overlap by {display(model.footprint_iou*100,2)}% (intersection over union).</p>}
    <p className="survey-dataset-links">{fit?.url&&<a href={fit.url} target="_blank" rel="noreferrer">Tokyo LiDAR survey</a>}{model.source?.url&&<a href={model.source.url} target="_blank" rel="noreferrer">PLATEAU building envelope</a>}</p>
  </div>;
}
