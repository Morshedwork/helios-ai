"""Prepare the Setagaya block from published PLATEAU CityGML, Tokyo LAS archives and GSI imagery.

python scripts/prepare-setagaya-block.py CITY.gml TOKYO_TILE.zip [ADDITIONAL_TILE.zip ...]

Requires Python 3.11+, numpy, scipy, shapely >=2.1, pyproj, laspy and Pillow.
The neighboring roofs are visualization meshes. The selected house has a separate validated
four-facet survey and panel layout in setagaya-plateau.json used for energy calculations.
"""
import argparse
import hashlib
import importlib
import json
import math
import zlib
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

import laspy
import numpy as np
import shapely
from PIL import Image
from pyproj import Transformer
from scipy.spatial import Delaunay, QhullError, cKDTree
from shapely.geometry import Polygon, box
from shapely.geometry.polygon import orient


site = importlib.import_module("prepare-setagaya")
BOUNDS = (-96., -112., 96., 60.)  # east min, north min, east max, north max
AERIAL_BOUNDS = (139.6527099609375, 35.643905237877306, 139.65545654296875, 35.64613722880241)
OUT = site.ASSETS / "setagaya-block.json"


def xyz(node, xy):
    values = np.fromstring(node.text, sep=" ").reshape(-1, 3)
    return np.column_stack((xy(values[:, 0], values[:, 1]), values[:, 2]))


def integer(node, name):
    value = node.findtext(".//{*}" + name)
    return int(value) if value and value.strip().isdigit() and int(value) != 9999 else None


def city_buildings(filename, xy):
    domain = box(*BOUNDS)
    w, s, e, n = AERIAL_BOUNDS
    aerial = box(*xy(s, w), *xy(n, e))
    rows = []
    for _, node in ElementTree.iterparse(filename, events=("end",)):
        if node.tag.split("}")[-1] != "Building":
            continue
        entry = node.find(".//{*}lod0RoofEdge//{*}Polygon")
        if entry is not None:
            outer = entry.find("./{*}exterior//{*}posList")
            ring = xyz(outer, xy) if outer is not None else None
            if ring is not None and domain.contains(shapely.Point(ring[:-1,:2].mean(axis=0))):
                holes = [xyz(h, xy)[:,:2] for h in entry.findall("./{*}interior//{*}posList")]
                polygon = orient(Polygon(ring[:,:2], holes), sign=1)
                if polygon.is_valid and polygon.area >= 3 and aerial.covers(polygon):
                    vertices = [xyz(p, xy) for p in node.findall(".//{*}lod1Solid//{*}exterior//{*}posList")]
                    if vertices:
                        altitudes = np.concatenate([p[:,2] for p in vertices])
                        base = float(altitudes.min())
                        actual_height = float(altitudes.max()-base)
                        if actual_height > .4:
                            reported = node.findtext(".//{*}measuredHeight")
                            local_id=node.findtext(".//{*}buildingID")
                            rows.append({"id":node.get(site.GML_ID), "local_id":local_id, "shape":polygon, "base":base,
                                         "height":actual_height, "reported_height":float(reported) if reported else None,
                                         "storeys":integer(node,"storeysAboveGround")})
        node.clear()
    return sorted(rows,key=lambda b:b["id"])


def read_laser(paths, origin, xy, datum):
    to_grid = Transformer.from_crs(4326,6677,always_xy=True)
    to_geo = Transformer.from_crs(6677,4326,always_xy=True)
    east,north = to_grid.transform(origin[1],origin[0])
    arrays, records = [], []
    for path in sorted(paths,key=lambda p:p.name):
        before = len(arrays)
        raw_count = 0
        with ZipFile(path) as archive:
            member = next(n for n in archive.namelist() if n.lower().endswith(".las"))
            with archive.open(member) as raw, laspy.open(raw) as source:
                for chunk in source.chunk_iterator(180_000):
                    gx,gy = np.asarray(chunk.x),np.asarray(chunk.y)
                    inside=(abs(gx-east)<157)&(abs(gy-north)<173)
                    classes=np.asarray(chunk.classification)
                    raw_count+=np.count_nonzero(inside&(classes!=2))
                    take=inside&~np.isin(classes,[2,3,4,5,7,18])&(np.asarray(chunk.return_number)==1)
                    if not take.any():
                        continue
                    lon,lat = to_geo.transform(gx[take],gy[take])
                    plan = xy(lat,lon)
                    arrays.append(np.column_stack((plan,np.asarray(chunk.z)[take]-datum)))
        with path.open("rb") as f:
            digest=hashlib.file_digest(f,"sha256").hexdigest()
        records.append({"tile":Path(member).stem,"sha256":digest,"cropped_non_ground_returns":int(raw_count),
                        "first_nonvegetation_returns":sum(len(a) for a in arrays[before:]),
                        "url":"https://gic-tokyo.s3.ap-northeast-1.amazonaws.com/2024/dig/lp/"+path.name})
    if not arrays:
        raise ValueError("Supplied laser tiles do not intersect the study area")
    return np.vstack(arrays),records


def dense_ring(coords,spacing=1.2):
    points=np.asarray(coords,dtype=float)
    dense=[]
    for a,b in zip(points[:-1],points[1:]):
        steps=max(1,math.ceil(np.linalg.norm(b-a)/spacing))
        dense.extend(a+(b-a)*k/steps for k in range(steps))
    return np.asarray(dense)


def rgb_for(poly,image,origin):
    w,s,e,n=AERIAL_BOUNDS
    H,W=image.shape[:2]
    coslat=math.cos(math.radians(origin[0]))
    def geo(x,y):
        return origin[0]+y/site.METRES, origin[1]+x/(site.METRES*coslat)
    ax,ay,bx,by=poly.bounds; lat0,lon0=geo(ax,ay);lat1,lon1=geo(bx,by)
    u=np.arange(max(0,math.floor((lon0-w)/(e-w)*W)),min(W,math.ceil((lon1-w)/(e-w)*W)))
    v=np.arange(max(0,math.floor((n-lat1)/(n-s)*H)),min(H,math.ceil((n-lat0)/(n-s)*H)))
    uu,vv=np.meshgrid(u,v)
    lon=w+(uu+.5)/W*(e-w);lat=n-(vv+.5)/H*(n-s)
    mask=shapely.contains_xy(poly.buffer(-.45),(lon-origin[1])*site.METRES*coslat,(lat-origin[0])*site.METRES)
    pixels=image[vv[mask],uu[mask]].astype(float)
    if len(pixels)<4:
        return None
    r,g,b=pixels.T
    keep=(g <= 1.18*np.maximum(r,b)+6)&(pixels.mean(axis=1)>19)
    clean=pixels[keep] if keep.sum()>=max(4,.32*len(pixels)) else pixels
    return "#"+"".join(f"{round(v):02x}" for v in np.median(clean,axis=0))


def local_height(queries,training):
    """Local robust regression retains a slope at eaves, unlike a nearest-point horizontal extension."""
    tree=cKDTree(training[:,:2])
    distance,index=tree.query(queries,k=min(24,len(training)))
    z=[]
    for q,d,idx in zip(queries,distance,index):
        pts=training[idx]
        A=np.column_stack((pts[:,:2]-q,np.ones(len(pts))))
        weights=1/(.15+d)**2
        coeff=np.array([0.,0.,np.median(pts[:,2])])
        for _ in range(2):
            fit=np.linalg.lstsq(A*weights[:,None],pts[:,2]*weights,rcond=None)[0]
            if np.linalg.norm(fit[:2])>1.65:
                break
            coeff=fit
            weights=weights*np.minimum(1,.12/np.maximum(.0001,abs(A@fit-pts[:,2])))
        z.append(np.clip(coeff[2],np.percentile(pts[:,2],10)-.25,np.percentile(pts[:,2],90)+.25))
    return np.asarray(z)


def triangulate_domain(poly, nodes, elevations):
    triangulation=Delaunay(nodes)
    vertices=[]; triangles=[]; index={}
    def store(p):
        # Quantize XY less than one centimetre and output indices shared by adjacent faces.
        key=tuple(np.round(p[:2],3))
        if key not in index:
            index[key]=len(vertices)
            vertices.append([float(key[0]),float(key[1]),round(float(p[2]),3)])
        return index[key]
    for ids in triangulation.simplices:
        plan=nodes[ids]; tri=Polygon(plan)
        if tri.area < 1e-7:
            continue
        if poly.covers(tri):
            faces=[plan]
        else:
            intersection=tri.intersection(poly)
            faces=[np.asarray(f.exterior.coords)[:3] for f in shapely.constrained_delaunay_triangles(intersection).geoms]
            if not faces:
                continue
        heights=elevations[ids]
        slope=np.linalg.solve(np.column_stack((plan,np.ones(3))),heights)
        for face in faces:
            if Polygon(face).area<1e-6:
                continue
            ab,ac=face[1]-face[0],face[2]-face[0]
            if ab[0]*ac[1]-ab[1]*ac[0]<0:
                face=face[::-1]
            corners=[store([*p,p@slope[:2]+slope[2]]) for p in face]
            if len(set(corners))==3:
                triangles.append(corners)
    return triangulation,vertices,triangles


def boundary_profiles(rings,vertices,triangles):
    """Return the exact TIN perimeter including new vertices inserted when clipping a concavity."""
    counts=Counter(tuple(sorted((i,j))) for face in triangles for i,j in zip(face,face[1:]+face[:1]))
    edge_nodes=sorted({i for edge,n in counts.items() if n==1 for i in edge})
    outline=np.asarray(vertices)[edge_nodes]
    result=[]
    for ring in rings:
        contour=[]; heights=[]
        for a,b in zip(ring,np.roll(ring,-1,axis=0)):
            axis=b-a; length=np.linalg.norm(axis)
            if length<.001:continue
            delta=outline[:,:2]-a
            t=(delta@axis)/(length*length)
            perp=abs(delta[:,0]*axis[1]-delta[:,1]*axis[0])/length
            ids=np.flatnonzero((perp<.0015)&(t>=-.0008/length)&(t<1-.0008/length))
            for i in ids[np.argsort(t[ids])]:
                pt=outline[i,:2].tolist()
                if not contour or pt!=contour[-1]:
                    contour.append(pt); heights.append(float(outline[i,2]))
        result.append((contour,heights))
    return result


def supported_planes(training, rng):
    """Discover planes from spatially local triples; assign support only to measured inliers."""
    remaining=training.copy()
    models=[]
    minimum=max(24,round(.011*len(training)))
    for _ in range(16):
        if len(remaining)<minimum:break
        # A local triple can belong to a small annex even when the main roof dominates the building.
        center=rng.integers(len(remaining),size=320)
        neighbors=cKDTree(remaining[:,:2]).query(remaining[center,:2],k=min(80,len(remaining)))[1]
        first=remaining[center]
        ri=np.arange(len(center))
        a=remaining[neighbors[ri,rng.integers(1,neighbors.shape[1],size=len(center))]]-first
        b=remaining[neighbors[ri,rng.integers(1,neighbors.shape[1],size=len(center))]]-first
        norm=np.cross(a,b);valid=abs(norm[:,2])>.05
        gradient=-norm[valid,:2]/norm[valid,2:3]
        intercept=first[valid,2]-np.sum(gradient*first[valid,:2],axis=1)
        cand=np.column_stack((gradient,intercept))[np.linalg.norm(gradient,axis=1)<1.45]
        if not len(cand):break
        sample=remaining[rng.choice(len(remaining),min(1100,len(remaining)),replace=False)]
        design=np.column_stack((sample[:,:2],np.ones(len(sample))))
        counts=(abs(design@cand.T-sample[:,2:3])<.09).sum(axis=0)
        plane=cand[np.argmax(counts)]
        A=np.column_stack((remaining[:,:2],np.ones(len(remaining))))
        mask=abs(A@plane-remaining[:,2])<.10
        if mask.sum()<minimum:break
        for tol in (.09,.12):
            plane=np.linalg.lstsq(A[mask],remaining[mask,2],rcond=None)[0]
            mask=abs(A@plane-remaining[:,2])<tol
        if np.linalg.norm(plane[:2])<1.5:models.append(plane)
        remaining=remaining[~mask]
    if not models:return [],[]
    models=np.array(models)
    pred=np.column_stack((training[:,:2],np.ones(len(training))))@models.T
    residual=abs(pred-training[:,2:3])
    winner=residual.argmin(axis=1)
    models_out=[]; trees=[]
    for i,plane in enumerate(models):
        support=training[(winner==i)&(residual[:,i]<.16),:2]
        if len(support)<minimum:continue
        # Reject isolated coplanar matches (e.g. a tree return at a similar altitude).
        neighbor_dist=cKDTree(support).query(support,k=min(7,len(support)))[0][:,-1]
        support=support[neighbor_dist<.95]
        if len(support)>=minimum:
            models_out.append(plane);trees.append(cKDTree(support))
    return np.array(models_out),trees


def clip_weights(polygon, delta):
    """Clip a convex polygon in barycentric coordinates to one fitted plane's support region."""
    if not len(polygon):return polygon
    signed=polygon@delta
    if np.all(signed<=1e-10):return polygon
    if np.all(signed>1e-10):return np.empty((0,3))
    result=[]
    for a,b,da,db in zip(polygon,np.roll(polygon,-1,axis=0),signed,np.roll(signed,-1)):
        if da<=0:result.append(a)
        if (da<0)!=(db<0):result.append(a+(b-a)*da/(da-db))
    return np.asarray(result)


def stepped_roof(geometry, out, rings, training, val, nodes, tin, shell, triangles, rng):
    """Model discontinuities as survey-supported adjoining surfaces with vertical step edges."""
    planes,trees=supported_planes(training,rng)
    if not len(planes):return "insufficient planar support"
    def scores(points):
        return np.column_stack([tree.query(points,k=3)[0].mean(axis=1) for tree in trees])
    distance=scores(nodes)
    simplex=tin.find_simplex(val[:,:2]);present=simplex>=0
    if present.mean()<.99:return "validation outside reconstructed domain"
    t=tin.transform[simplex[present]]
    w=np.einsum("ijk,ik->ij",t[:,:2],val[present,:2]-t[:,2])
    weights=np.column_stack((w,1-w.sum(axis=1)))
    # Use the same piecewise-linear support partition in verification and in the exported mesh.
    labels=np.einsum("ij,ijk->ik",weights,distance[tin.simplices[simplex[present]]]).argmin(axis=1)
    p=planes[labels];prediction=np.sum(p[:,:2]*val[present,:2],axis=1)+p[:,2]
    median,p90,p95=np.percentile(abs(prediction-val[present,2]),[50,90,95])
    if median>.22 or p90>.58 or p95>1.00:return "held-out elevation error"
    xy=np.asarray(shell)[:,:2]
    # Some nodes were introduced at a clipped concavity. Interpolate support distances
    # from their original triangulation to preserve exactly the held-out classifier.
    s=tin.find_simplex(xy,tol=.003)
    s[s<0]=0
    t=tin.transform[s];w=np.einsum("ijk,ik->ij",t[:,:2],xy-t[:,2])
    field=np.einsum("ij,ijk->ik",np.column_stack((w,1-w.sum(axis=1))),distance[tin.simplices[s]])
    # For a point moved just outside a triangulation hull by mm-quantization, use its support directly.
    bad=(w.min(axis=1)<-.025)|(w.sum(axis=1)>1.025)
    if bad.any():field[bad]=scores(xy[bad])
    points=[];faces=[];lookup={};seams={}
    def vertex(plan,pi):
        key=(round(float(plan[0]),3),round(float(plan[1]),3),int(pi))
        if key not in lookup:
            lookup[key]=len(points)
            points.append([key[0],key[1],round(float(np.dot(key[:2],planes[pi,:2])+planes[pi,2]),3)])
        return lookup[key]
    for tri in triangles:
        plan=xy[tri];values=field[tri]
        # A plane whose best support distance exceeds another's at all corners cannot own this cell.
        candidates=[i for i in range(len(planes)) if not any(np.all(values[:,j]<values[:,i]-1e-9) for j in range(len(planes)) if i!=j)]
        for i in candidates:
            region=np.eye(3)
            for j in candidates:
                if j!=i:region=clip_weights(region,values[:,i]-values[:,j])
                if not len(region):break
            if len(region)<3:continue
            ids=[]
            for corner in region@plan:
                ix=vertex(corner,i)
                if not ids or ids[-1]!=ix:ids.append(ix)
            if len(ids)>1 and ids[0]==ids[-1]:ids.pop()
            if len(ids)<3:continue
            for a,b in zip(ids[1:-1],ids[2:]):
                v0,v1,v2=[points[k] for k in (ids[0],a,b)]
                signed=(v1[0]-v0[0])*(v2[1]-v0[1])-(v1[1]-v0[1])*(v2[0]-v0[0])
                if signed>1e-7:faces.append([ids[0],a,b])
            for a,b in zip(ids,ids[1:]+ids[:1]):
                ka,kb=tuple(points[a][:2]),tuple(points[b][:2])
                key=tuple(sorted((ka,kb)))
                if key in seams:
                    other=seams.pop(key);oa,ob,op=other
                    if op==i:continue
                    if ka!=tuple(points[oa][:2]):oa,ob=ob,oa
                    separation=max(abs(points[a][2]-points[oa][2]),abs(points[b][2]-points[ob][2]))
                    if separation>.70:
                        midpoint=(np.asarray(ka)+kb)*.5
                        if max(trees[pi].query(midpoint,k=3)[0].mean() for pi in (i,op))>1.15:
                            return "unsupported roof step"
                    # Close the vertical face when observed roof levels differ. These faces have zero plan area.
                    if abs(points[a][2]-points[oa][2])>.001:faces.append([b,a,oa])
                    if abs(points[b][2]-points[ob][2])>.001:faces.append([b,oa,ob])
                else:seams[key]=(a,b,i)
    if not faces:return "roof triangulation empty"
    profiles=boundary_profiles(rings,points,faces)
    if any(len(r)<3 for r,h in profiles):return "unresolved eave ring"
    out.update(basis="lidar",method="spatially supported roof planes",facet_count=len(planes),vertices=points,triangles=faces,
               validation_returns=int(present.sum()),median_error_m=round(float(median),3),p95_error_m=round(float(p95),3))
    return profiles


def assess(geometry,out,raw,ground,height):
    area=geometry.area
    interior=geometry.buffer(-.25)
    mask=shapely.contains_xy(interior,raw[:,0],raw[:,1])
    raw=raw[mask & (raw[:,2]>ground+max(1.5,height*.38)) & (raw[:,2]<ground+max(height+4.5,height*1.45))]
    out["return_count"]=len(raw)
    # Multiple strips see roof tops, balconies and facades at nearly the same plan location.
    # Keep a grid-cell surface before holdout; this is a DSM of first echoes, independent of any fitted model.
    if len(raw):
        order=np.argsort(-raw[:,2],kind="stable")
        cells=np.floor(raw[order,:2]/.36).astype(np.int32)
        _,first=np.unique(cells,axis=0,return_index=True)
        raw=raw[order[first]]
    out["surface_samples"]=len(raw)
    if len(raw)<max(35,area*1.5):
        return "insufficient elevated returns"
    rng=np.random.default_rng(zlib.crc32(out["id"].encode()))
    perm=rng.permutation(len(raw)); val=raw[perm[::5]]; training=np.delete(raw[perm],np.arange(0,len(raw),5),axis=0)
    tree=cKDTree(training[:,:2]); _, near=tree.query(training[:,:2],k=min(11,len(training)))
    training=training[abs(training[:,2]-np.median(training[near,2],axis=1))<.63]
    if len(training)<28:return "insufficient consistent returns"
    tree=cKDTree(training[:,:2]);xmin,ymin,xmax,ymax=geometry.bounds
    xs,ys=np.meshgrid(np.arange(xmin+.35,xmax,.7),np.arange(ymin+.35,ymax,.7))
    valid=shapely.contains_xy(interior,xs,ys)
    query=np.column_stack((xs[valid],ys[valid]))
    if not len(query):return "narrow or undersampled footprint"
    d,_=tree.query(query)
    covered=round(float(np.mean(d<1.05)),3);out["support_fraction"]=covered
    if covered<.94:return "partial laser coverage"
    rings=[np.asarray(geometry.exterior.coords)[:-1],*[np.asarray(r.coords)[:-1] for r in geometry.interiors]]
    boundaries=np.vstack([dense_ring(np.vstack((r,r[0]))) for r in rings])
    edge_d,_=tree.query(boundaries)
    if np.max(edge_d)>2.05:return "unsupported perimeter"
    # Regular support nodes sample the roof at 1.1 m; measured local planes set every elevation.
    xs,ys=np.meshgrid(np.arange(xmin+.55,xmax,1.1),np.arange(ymin+.55,ymax,1.1))
    valid=shapely.contains_xy(geometry.buffer(-.42),xs,ys)
    inner=np.column_stack((xs[valid],ys[valid]))
    nodes=np.unique(np.vstack((boundaries,inner)).round(6),axis=0)
    z=local_height(nodes,training)
    try:
        tin,vertices,triangles=triangulate_domain(geometry,nodes,z)
    except (QhullError,np.linalg.LinAlgError):
        return "degenerate roof triangulation"
    if not triangles:return "roof triangulation empty"
    mesh=np.asarray(vertices)[np.asarray(triangles)]
    edge1=mesh[:,1]-mesh[:,0];edge2=mesh[:,2]-mesh[:,0]
    normals=np.cross(edge1,edge2);areas=abs(normals[:,2])/2
    if abs(areas.sum()-area)>max(.025,area*.0005):return "incomplete footprint triangulation"
    slope=np.linalg.norm(normals[:,:2],axis=1)/np.maximum(abs(normals[:,2]),1e-9)
    stepped=np.any((areas>.025)&(slope>1.8)&(np.ptp(mesh[:,:,2],axis=1)>.70))
    simplex=tin.find_simplex(val[:,:2]); present=simplex>=0
    if present.mean()<.99:return "validation outside reconstructed domain"
    t=tin.transform[simplex[present]]; w=np.einsum('ijk,ik->ij',t[:,:2],val[present,:2]-t[:,2])
    pred=np.sum(np.column_stack((w,1-w.sum(axis=1)))*z[tin.simplices[simplex[present]]],axis=1)
    err=abs(pred-val[present,2])
    median,p90,p95=np.percentile(err,[50,90,95])
    out.update(validation_returns=len(err),median_error_m=round(float(median),3),p95_error_m=round(float(p95),3))
    if stepped or median>.22 or p90>.58 or p95>1.00:
        return stepped_roof(geometry,out,rings,training,val,nodes,tin,vertices,triangles,rng)
    profiles=boundary_profiles(rings,vertices,triangles)
    if any(len(r)<3 for r,h in profiles):return "unresolved eave ring"
    out.update(basis="lidar",method="local surface triangulation",vertices=vertices,triangles=triangles)
    return profiles


def selected_roof(model,footprint,roof):
    """Reuse the house's dedicated four-plane fit, including its ridge vertices and validation results."""
    vertices=[];triangles=[];lookup={}
    for surface in model["surfaces"]:
        if surface["kind"]!="roof":continue
        pts=np.asarray(surface["vertices"])
        boundary=Polygon(pts[:,:2])
        _,local,faces=triangulate_domain(boundary,pts[:,:2],pts[:,2])
        indices=[]
        for point in local:
            key=tuple(point)
            if key not in lookup:
                lookup[key]=len(vertices);vertices.append(point)
            indices.append(lookup[key])
        triangles.extend([[indices[i] for i in tri] for tri in faces])
    fit=model["roof_fit"]
    roof.update(basis="lidar",method="dedicated validated roof planes",return_count=fit["roof_returns"],
                validation_returns=fit["validation_returns"],median_error_m=fit["median_vertical_residual_m"],
                p95_error_m=fit["p95_vertical_residual_m"],facet_count=fit["facet_count"],vertices=vertices,triangles=triangles)
    rings=[np.asarray(footprint.exterior.coords)[:-1],*[np.asarray(h.coords)[:-1] for h in footprint.interiors]]
    return boundary_profiles(rings,vertices,triangles)


def create(args):
    origin,xy,_=site.source_frame()
    primary=json.loads((site.ASSETS/"setagaya-plateau.json").read_text(encoding="utf-8"))
    datum=primary["ground_elevation_m"]
    rows=city_buildings(args.citygml,xy)
    print(f"Matched {len(rows)} complete PLATEAU footprints inside the aerial mosaic.",flush=True)
    if not any(b["id"]==site.BUILDING_ID for b in rows):raise ValueError("Selected PLATEAU building missing")
    cloud,sources=read_laser(args.las,origin,xy,datum);tree=cKDTree(cloud[:,:2])
    print(f"Read {len(cloud):,} first echoes after ground and vegetation class filtering from {len(sources)} archives.",flush=True)
    image=np.asarray(Image.open(site.ASSETS/"setagaya-gsi-aerial.jpg").convert("RGB"))
    buildings=[]
    for row in rows:
        poly=row["shape"];ground=round(row["base"]-datum,3);height=round(row["height"],3)
        xmin,ymin,xmax,ymax=poly.bounds;center=np.array([(xmin+xmax)/2,(ymin+ymax)/2])
        raw=cloud[tree.query_ball_point(center,np.hypot(xmax-xmin,ymax-ymin)/2+.01)]
        roof={"id":row["id"],"color":rgb_for(poly,image,origin)}
        result=selected_roof(primary,poly,roof) if row["id"]==site.BUILDING_ID else assess(poly,roof,raw,ground,height)
        if isinstance(result,str):
            roof.update(basis="lod1",method="PLATEAU LoD1 envelope",reason=result)
            rings=[np.asarray(poly.exterior.coords)[:-1],*[np.asarray(r.coords)[:-1] for r in poly.interiors]]
            nodes=np.vstack(rings);level=round(ground+height,3)
            _,verts,tris=triangulate_domain(poly,nodes,np.full(len(nodes),level))
            roof.update(vertices=verts,triangles=tris)
            profiles=boundary_profiles(rings,verts,tris)
        else:profiles=result
        roof.pop("id")
        buildings.append({"id":row["id"],"local_id":row["local_id"],"footprint":profiles[0][0],"holes":[p for p,z in profiles[1:]],
                          "eave_m":profiles[0][1],"hole_eave_m":[z for p,z in profiles[1:]],"ground_m":ground,
                          "height_m":height,"reported_height_m":row["reported_height"],"storeys":row["storeys"],"roof":roof})
    accepted=[b["roof"] for b in buildings if b["roof"]["basis"]=="lidar"]
    metrics={"building_count":len(buildings),"laser_roofs":len(accepted),"lod1_roofs":len(buildings)-len(accepted),
             "source_storeys_count":sum(b["storeys"] is not None for b in buildings),
             "source_local_ids_count":sum(bool(b["local_id"]) for b in buildings),
             "footprint_area_m2":round(sum(b["shape"].area for b in rows),1),
             "laser_roof_area_m2":round(sum(row["shape"].area for row,b in zip(rows,buildings) if b["roof"]["basis"]=="lidar"),1),
             "held_out_returns":sum(b["validation_returns"] for b in accepted),
             "median_building_p95_m":round(float(np.median([b["p95_error_m"] for b in accepted])),3) if accepted else None,
             "fallback_reasons":dict(Counter(b["roof"]["reason"] for b in buildings if b["roof"]["basis"]=="lod1"))}
    return {"origin":[*origin,datum],"axes":["east_m","north_m","up_m"],"bounds_enu_m":list(BOUNDS),
            "selected_id":site.BUILDING_ID,"coverage":metrics,
            "sources":{"citygml":{"catalog":site.CITY_URL,"tile":site.PLATEAU_TILE,
                                  "sha256":hashlib.sha256(args.citygml.read_bytes()).hexdigest(),"license":"CC BY 4.0"},
                       "lidar":{"catalog":site.SURVEY_URL,"archives":sources,"horizontal_crs":"EPSG:6677",
                                "surface_grid_m":.36,"surface_returns":"First echoes, excluding ground, vegetation and noise classifications. One maximum elevation per grid cell precedes the independent 20% holdout.",
                                "license":"Tokyo Metropolitan Government, CC BY"},
                       "roof_colors":{"source":"GSI seamlessphoto, median pixels inside each footprint","catalog":"https://maps.gsi.go.jp/development/index.html",
                                      "bounds_wsen":list(AERIAL_BOUNDS),"asset":"setagaya-gsi-aerial.jpg"}},
            "method":"Each PLATEAU footprint has its mean exterior corner position inside the study bounds and lies entirely within the GSI mosaic. Neighboring roofs use Tokyo first-echo maxima on a 0.36 m grid. Robust local triangulation at 1.1 m spacing or adjoining spatially supported planes must cover at least 94% of test locations. Independent held-out cell heights must pass all limits (median error <=0.22 m, p90 <=0.58 m, p95 <=1.0 m). Reconstructed level changes greater than 0.70 m require three inliers on each side within 1.15 m mean distance. Other roofs retain the recorded PLATEAU LoD1 height. Storeys and local IDs are CityGML attributes; unknown storeys are null. The selected house retains its separately validated laser-plane survey and solar layout.",
            "buildings":buildings}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("citygml",type=Path)
    parser.add_argument("las",type=Path,nargs="+")
    parser.add_argument("--output",type=Path,default=OUT)
    options=parser.parse_args();data=create(options)
    options.output.write_text(json.dumps(data,separators=(",",":"),allow_nan=False),encoding="utf-8")
    print(json.dumps(data["coverage"],indent=2))
