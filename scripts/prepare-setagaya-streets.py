"""Prepare the registered Setagaya streets, terrain and evidence-based vegetation.

Uses numpy, shapely, Pillow and pyproj. Run from the project root. Source files
are cached under .runtime; the browser only needs the compact JSON output.
"""
import json
import math
import os
import site
import struct
import sys
import urllib.request
import xml.etree.ElementTree as ET
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from shapely import constrained_delaunay_triangles, contains_xy, make_valid
from shapely.geometry import LineString, Polygon, box
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".runtime"
ASSETS = ROOT / "frontend/public/assets"
for package in ("streets-imaging", "lidar-deps"):
    site.addsitedir(str(CACHE/package))
if os.name == "nt" and (CACHE/"lidar-deps/pyproj.libs").is_dir():
    dll = os.add_dll_directory(str(CACHE/"lidar-deps/pyproj.libs"))
from PIL import Image
from pyproj import Transformer

ORIGIN = (35.64552826849089, 139.6539613619096, 38.006)
WEST, SOUTH, EAST, NORTH = -96, -112, 96, 60
LIMIT = box(WEST, SOUTH, EAST, NORTH)
PHOTO = (35.643905237877306, 139.6527099609375, 35.64613722880241, 139.65545654296875)
ROAD_URL = ("https://assets.cms.plateau.reearth.io/assets/b4/38c131-2e1e-4226-95f7-44f2b12debd7/"
            "13112_setagaya-ku_pref_2025_citygml_1_op/udx/tran/53393572_tran_6697_op.gml")
LAS_TILES = ("09LD3519","09LD3509")
LAS_BASE = "https://gic-tokyo.s3.ap-northeast-1.amazonaws.com/2024/dig/lp"
LAS_URLS = [f"{LAS_BASE}/{tile}.zip" for tile in LAS_TILES]
GSI = "https://cyberjapandata.gsi.go.jp/xyz"
phi = math.radians(ORIGIN[0])
NORTH_SCALE = 111132.92-559.82*math.cos(2*phi)+1.175*math.cos(4*phi)
EAST_SCALE = 111412.84*math.cos(phi)-93.5*math.cos(3*phi)


def cache_file(name, url):
    path = CACHE/name
    if not path.exists():
        with urllib.request.urlopen(url, timeout=60) as response:
            path.write_bytes(response.read())
    return path


def polygons(g):
    if g.is_empty:
        return []
    if g.geom_type == "Polygon":
        return [g]
    return [p for child in getattr(g,"geoms",[]) for p in polygons(child)]


def local(lat, lon):
    return ((lon-ORIGIN[1])*EAST_SCALE, (lat-ORIGIN[0])*NORTH_SCALE)


def serialize(coords):
    return [[round(e,2),round(n,2)] for e,n in coords]


def official_roads():
    source = ET.parse(cache_file("53393572_setagaya_2025_tran.gml",ROAD_URL))
    regions, features = [], []
    def points(node):
        raw = np.fromstring(node.find(".//{*}posList").text,sep=" ").reshape(-1,3)
        return [local(lat,lon) for lat,lon,_ in raw]
    for road in source.iterfind(".//{*}Road"):
        for surface in road.findall(".//{*}lod1MultiSurface//{*}Polygon"):
            exterior = points(surface.find("{*}exterior"))
            holes = [points(inner) for inner in surface.findall("{*}interior")]
            for piece in polygons(make_valid(Polygon(exterior,holes)).intersection(LIMIT)):
                if piece.area < .12:
                    continue
                regions.append(piece)
                features.append({"id":road.get("{http://www.opengis.net/gml}id"),
                                 "outline":serialize(list(piece.exterior.coords)[:-1]),
                                 "holes":[serialize(list(h.coords)[:-1]) for h in piece.interiors]})
    return unary_union(regions), features


def buildings():
    result=[]
    for kind,_,_,outline in json.loads((ASSETS/"tokyo.json").read_text(encoding="utf-8-sig")):
        if kind=="building" and len(outline)>3:
            polygon=Polygon([local(*p) for p in outline])
            if polygon.intersects(LIMIT):
                result.append(make_valid(polygon))
    return unary_union(result)


def laser_points():
    """Read recorded XYZ, classification and RGB in the selected true ENU frame."""
    project=Transformer.from_crs("EPSG:4326","EPSG:6677",always_xy=True)
    ex,ny=project.transform(ORIGIN[1],ORIGIN[0])
    ex1,ny1=project.transform(ORIGIN[1]+.00001,ORIGIN[0])
    ee,en=np.array([ex1-ex,ny1-ny])/math.hypot(ex1-ex,ny1-ny)
    frame=np.array([[ee,en],[-en,ee]])
    def read_tile(tile):
      chunks=[]
      file=cache_file(f"{tile}.zip",f"{LAS_BASE}/{tile}.zip")
      with ZipFile(file) as archive, archive.open(f"{tile}.las") as stream:
        header=stream.read(227)
        assert header[:4]==b"LASF" and header[104]==3
        offset=struct.unpack_from("<I",header,96)[0]
        size=struct.unpack_from("<H",header,105)[0]
        count=struct.unpack_from("<I",header,107)[0]
        scales=np.array(struct.unpack_from("<3d",header,131))
        offsets=np.array(struct.unpack_from("<3d",header,155))
        stream.read(offset-len(header))
        dtype=np.dtype({"names":["x","y","z","cls","red","green","blue"],
                        "formats":["<i4","<i4","<i4","u1","<u2","<u2","<u2"],
                        "offsets":[0,4,8,15,28,30,32],"itemsize":size})
        for first in range(0,count,16000):
            rows=np.frombuffer(stream.read(size*min(16000,count-first)),dtype=dtype)
            x,y=rows["x"]*scales[0]+offsets[0]-ex,rows["y"]*scales[1]+offsets[1]-ny
            enu=np.column_stack((x,y))@frame.T
            mask=(enu[:,0]>=WEST-3)&(enu[:,0]<=EAST+3)&(enu[:,1]>=SOUTH-3)&(enu[:,1]<=NORTH+3)
            r=rows[mask]
            if len(r):
                chunks.append(np.column_stack((enu[mask],r["z"]*scales[2]+offsets[2]-ORIGIN[2],
                                             r["cls"]&31,r["red"]/257,r["green"]/257,r["blue"]/257)).astype(np.float32))
      return np.concatenate(chunks)
    return np.concatenate([read_tile(tile) for tile in LAS_TILES])


def terrain(points):
    step=4
    xs=np.arange(WEST,EAST+1,step)
    ys=np.arange(SOUTH,NORTH+1,step)
    elevations=np.zeros((len(ys),len(xs)))
    source_tiles={}
    for j,n in enumerate(ys):
        for i,e in enumerate(xs):
            lat=ORIGIN[0]+n/NORTH_SCALE;lon=ORIGIN[1]+e/EAST_SCALE
            size=256*2**15
            x=(lon+180)/360*size-.5;y=(1-math.asinh(math.tan(math.radians(lat)))/math.pi)*size/2-.5
            ix,iy=math.floor(x),math.floor(y);dx,dy=x-ix,y-iy
            total=0
            for k,l,w in ((ix,iy,(1-dx)*(1-dy)),(ix+1,iy,dx*(1-dy)),(ix,iy+1,(1-dx)*dy),(ix+1,iy+1,dx*dy)):
                tile=(k//256,l//256)
                if tile not in source_tiles:
                    url=f"{GSI}/dem5a/15/{tile[0]}/{tile[1]}.txt"
                    tile_file=cache_file(f"setagaya-dem5a-15-{tile[0]}-{tile[1]}.txt",url)
                    source_tiles[tile]=np.genfromtxt(tile_file,delimiter=",",missing_values="e")
                total+=source_tiles[tile][l%256,k%256]*w
            elevations[j,i]=total-ORIGIN[2]
    if not np.all(np.isfinite(elevations)):
        raise ValueError("Missing GSI terrain coverage")
    ground=points[points[:,3]==2,:3]
    gx=np.rint((ground[:,0]-WEST)/step).astype(int);gy=np.rint((ground[:,1]-SOUTH)/step).astype(int)
    keep=(gx>=0)&(gx<len(xs))&(gy>=0)&(gy<len(ys))
    keys=gy[keep]*len(xs)+gx[keep]
    order=np.argsort(keys);vals=ground[keep,2][order];keys=keys[order]
    for key,start,count in zip(*np.unique(keys,return_index=True,return_counts=True)):
        if count>=5:
            j,i=divmod(key,len(xs))
            # The median suppresses isolated ground returns along building edges.
            elevations[j,i]=np.median(vals[start:start+count])
    return {"step":step,"cols":len(xs),"rows":len(ys),"heights_cm":np.rint(elevations*100).astype(int).ravel().tolist(),
            "dem_tiles":[f"{GSI}/dem5a/15/{x}/{y}.txt" for x,y in source_tiles]}


def road_mesh(region):
    """Cut the real road polygons at terrain grid lines to follow local slopes."""
    verts,indices,lookup=[],[],{}
    for x in range(WEST,EAST,4):
        for y in range(SOUTH,NORTH,4):
            cut=region.intersection(box(x,y,x+4,y+4))
            if cut.is_empty: continue
            lower=Polygon([(x,y),(x+4,y),(x+4,y+4)])
            upper=Polygon([(x,y),(x+4,y+4),(x,y+4)])
            for p in polygons(cut.intersection(lower))+polygons(cut.intersection(upper)):
                if p.area<.0001: continue
                for tri in constrained_delaunay_triangles(p).geoms:
                    face=[]
                    for e,n in list(tri.exterior.coords)[:3]:
                        pt=(round(e,2),round(n,2))
                        if pt not in lookup:
                            lookup[pt]=len(verts);verts.append(pt)
                        face.append(lookup[pt])
                    if len(set(face))==3:
                        indices.extend(face)
    return {"vertices":verts,"indices":indices}


def street_edges(region):
    # Discard artificial boundaries where roads continue off the edge of the model.
    lines=region.boundary.difference(LIMIT.boundary.buffer(.045))
    if lines.geom_type=="LineString": lines=[lines]
    else: lines=lines.geoms
    return [serialize(line.simplify(.05).segmentize(2).coords) for line in lines if isinstance(line,LineString) and line.length>.6]


def vegetation(region, structures, laser, topography):
    image=np.asarray(Image.open(ASSETS/"setagaya-gsi-aerial.jpg").convert("RGB"),dtype=float)
    h,w,_=image.shape
    s,l,n,r=PHOTO
    xs=local(ORIGIN[0],l)[0]+(np.arange(w)+.5)*(r-l)*EAST_SCALE/w
    ys=local(n,ORIGIN[1])[1]-(np.arange(h)+.5)*(n-s)*NORTH_SCALE/h
    e,north=np.meshgrid(xs,ys)
    # This near-north-up 248 m crop has under a centimetre of Mercator curvature.
    red,green,blue=image.transpose(2,0,1)
    mask=((green-red)>3)&((green-blue)>7)&(green>30)&(green<200)&(green>(red+green+blue)*.345)
    mask&=(e>WEST+.8)&(e<EAST-.8)&(north>SOUTH+.8)&(north<NORTH-.8)
    mask&=~contains_xy(unary_union([structures.buffer(.35),region.buffer(.3)]),e,north)
    area=abs((xs[1]-xs[0])*(ys[1]-ys[0]))
    trees=[]
    for sy,sx in zip(*np.nonzero(mask)):
        if not mask[sy,sx]:continue
        q=deque([(sy,sx)]);mask[sy,sx]=False;component=[]
        while q:
            py,px=q.popleft();component.append((py,px))
            for dy,dx in ((-1,0),(1,0),(0,-1),(0,1)):
                a,b=py+dy,px+dx
                if 0<=a<h and 0<=b<w and mask[a,b]:
                    mask[a,b]=False;q.append((a,b))
        if len(component)*area<2.7:continue
        yy,xx=np.array(component).T
        # Choose an observed vegetation pixel nearest the component centroid.
        at=np.argmin((xx-np.mean(xx))**2+(yy-np.mean(yy))**2)
        cx,cy=xs[xx[at]],ys[yy[at]]
        radius=min(5.4,math.sqrt(len(component)*area/math.pi))
        clearance=min(structures.distance(box(cx-.01,cy-.01,cx+.01,cy+.01)),
                      region.distance(box(cx-.01,cy-.01,cx+.01,cy+.01)))
        radius=min(radius,max(.36,clearance+.15))
        if radius<.68:continue
        pts=laser[(abs(laser[:,0]-cx)<=radius)&(abs(laser[:,1]-cy)<=radius)]
        pts=pts[((pts[:,0]-cx)**2+(pts[:,1]-cy)**2)<=radius**2]
        ix=round((cx-WEST)/topography['step']);iy=round((cy-SOUTH)/topography['step'])
        ground=topography['heights_cm'][iy*topography['cols']+ix]*.01
        vegetation_pts=pts[(pts[:,3]!=2)&(pts[:,5]>pts[:,4]+1)&(pts[:,5]>pts[:,6]+2)&(pts[:,2]>ground+.65)]
        height=float(np.percentile(vegetation_pts[:,2]-ground,88)) if len(vegetation_pts)>=9 else 0
        # Tall isolated returns over a tiny color patch can be adjacent facades,
        # wires or overhanging crowns. Leave the low patch without inferred height.
        if height>max(6.,5.5*radius):
            height=0
        rgb=np.median(image[yy,xx],axis=0).astype(int).tolist()
        trees.append({"east":round(cx,2),"north":round(cy,2),"radius_m":round(radius,2),"height_m":round(height,2),
                      "height_basis":"colored laser returns" if height else "unmeasured low canopy marker","color":rgb})
    return trees


def peripheral_context():
    """Bundle the actual GSI neighborhood photo and the unsurveyed outer PLATEAU envelopes."""
    zoom,x0,y0,tiles=18,232762,103256,6
    mosaic=Image.new("RGB",(tiles*256,tiles*256))
    def fetch(pair):
        x,y=pair
        path=cache_file(f"setagaya-ortho-{zoom}-{x}-{y}.jpg",f"{GSI}/seamlessphoto/{zoom}/{x}/{y}.jpg")
        with Image.open(path) as im:
            return x,y,im.convert("RGB")
    with ThreadPoolExecutor(max_workers=8) as pool:
        for x,y,img in pool.map(fetch,[(x,y) for y in range(y0,y0+tiles) for x in range(x0,x0+tiles)]):
            mosaic.paste(img,((x-x0)*256,(y-y0)*256))
    # The existing 512 px center mosaic is registered on exactly these four tiles.
    with Image.open(ASSETS/"setagaya-gsi-aerial.jpg") as core:
        mosaic.paste(core,((232764-x0)*256,(103258-y0)*256))
    photo="setagaya-gsi-context.jpg"
    mosaic.save(ASSETS/photo,quality=88,optimize=True,subsampling=0)
    def geo(x,y):
        return math.degrees(math.atan(math.sinh(math.pi*(1-2*y/2**zoom)))),x/2**zoom*360-180
    s,w=geo(x0,y0+tiles);n,e=geo(x0+tiles,y0)
    block=json.loads((ASSETS/"setagaya-block.json").read_text("utf-8-sig"))
    exclude={b["id"] for b in block["buildings"]}
    geometry=[]
    study=LIMIT.buffer(65,join_style="round")
    building_url=block["sources"]["citygml"]["tile"]
    filename=cache_file("53393572_setagaya_2025_bldg.gml",building_url)
    for _,node in ET.iterparse(filename,events=("end",)):
        if node.tag.split("}")[-1]!="Building": continue
        id=node.get("{http://www.opengis.net/gml}id")
        if id not in exclude:
            roof=node.find(".//{*}lod0RoofEdge//{*}Polygon")
            outline=roof.find("./{*}exterior//{*}posList") if roof is not None else None
            if outline is not None:
                def ring(pos):
                    xyz=np.fromstring(pos.text,sep=" ").reshape(-1,3)
                    return [local(lat,lon) for lat,lon,_ in xyz]
                raw=ring(outline)
                if raw and study.contains(Polygon(raw).representative_point()):
                    holes=[ring(p) for p in roof.findall("./{*}interior//{*}posList")]
                    poly=make_valid(Polygon(raw,holes))
                    solids=node.findall(".//{*}lod1Solid//{*}exterior//{*}posList")
                    if solids and poly.geom_type=="Polygon" and poly.area>3:
                        z=np.concatenate([np.fromstring(p.text,sep=" ").reshape(-1,3)[:,2] for p in solids])
                        if z.max()-z.min()>.4:
                            outer=serialize(list(poly.exterior.coords)[:-1])
                            inner=[serialize(list(h.coords)[:-1]) for h in poly.interiors]
                            geometry.append({"id":id,"ring":outer,"holes":inner,
                                             "base":round(z.min()-ORIGIN[2],2),"top":round(z.max()-ORIGIN[2],2)})
        node.clear()
    return {"asset":photo,"photo_bounds":[s,w,n,e],"envelopes":geometry,"buffer_m":65,
            "source":{"imagery":"Geospatial Information Authority of Japan, seamlessphoto",
                      "catalog":"https://maps.gsi.go.jp/development/ichiran.html","tiles":f"{GSI}/seamlessphoto/{zoom}/{{x}}/{{y}}.jpg",
                      "tile_bounds":[x0,y0,x0+tiles-1,y0+tiles-1],"buildings":block["sources"]["citygml"]}}


if __name__=="__main__":
    CACHE.mkdir(exist_ok=True)
    output=ASSETS/"setagaya-streets.json"
    if "--context-only" in sys.argv:
        data=json.loads(output.read_text("utf8"))
        data["context"]=peripheral_context()
        output.write_text(json.dumps(data,separators=(",",":"),ensure_ascii=False)+"\n",encoding="utf8")
        print("Peripheral envelopes",len(data["context"]["envelopes"]))
        sys.exit(0)
    road_region,roads=official_roads()
    structures=buildings()
    laser=laser_points()
    grid=terrain(laser)
    trees=vegetation(road_region,structures,laser,grid)
    data={"version":1,"origin":ORIGIN,"bounds":[WEST,SOUTH,EAST,NORTH],"terrain":grid,"roads":roads,
          "road_mesh":road_mesh(road_region),"edge_runs":street_edges(road_region),"trees":trees,
          "photo_bounds":PHOTO,"road_area_m2":round(road_region.area,1),
          "sources":{"roads":{"name":"Project PLATEAU, MLIT. Setagaya 2025 LoD1 transportation polygons","url":ROAD_URL,
                              "catalog":"https://www.geospatial.jp/ckan/dataset/plateau-13112-setagaya-ku-2025","license":"CC BY 4.0"},
                     "terrain":{"name":"GSI DEM5A and Tokyo classified airborne ground returns",
                                "url":"https://maps.gsi.go.jp/development/demtile.html","lidar":LAS_URLS},
                     "vegetation":{"name":"GSI seamlessphoto color patches outside mapped buildings and roads; heights estimated where colored LiDAR returns coincide",
                                   "url":"https://maps.gsi.go.jp/development/ichiran.html","lidar":LAS_URLS},
                     "structures":{"name":"OpenStreetMap footprints used to exclude buildings","license":"ODbL 1.0","url":"https://www.openstreetmap.org/copyright"}},
          "interpretation":"Road widths follow mapped polygon edges. Asphalt, narrow edge drains and vegetation forms are illustrated."}
    data["context"]=peripheral_context()
    output.write_text(json.dumps(data,separators=(",",":"),ensure_ascii=False)+"\n",encoding="utf8")
    print("Road polygons",len(roads),"road area",data['road_area_m2'],"m²; canopy patches",len(trees),
          "with height evidence",sum(t['height_m']>0 for t in trees),"bytes",output.stat().st_size)
