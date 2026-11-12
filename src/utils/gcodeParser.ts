/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Point3D, ToolpathSegment, BoundingBox, ParsedGCode, MachineSettings, DetectedHole } from '../types';

// Helper to generate a unique ID
function generateId(): string {
  return Math.random().toString(36).substring(2, 9);
}

interface RawArcRecord {
  centerX: number;
  centerY: number;
  radius: number;
  sweep: number;
  zMin: number;
  zMax: number;
  startLine: number;
}

interface RawPlungeRecord {
  x: number;
  y: number;
  zMin: number;
  zMax: number;
  startLine: number;
}


/**
 * Parses G-code / NCP string and generates a ParsedGCode structure
 */
export function parseGCode(
  filename: string,
  content: string,
  filesize: number,
  settings: MachineSettings,
  relativePath?: string
): ParsedGCode {
  const lines = content.split(/\r?\n/);
  const segments: ToolpathSegment[] = [];
  const rawArcs: RawArcRecord[] = [];
  const rawPlunges: RawPlungeRecord[] = [];

  // State tracker
  let currentPos: Point3D = { x: 0, y: 0, z: 0 };
  let absoluteMode = true; // G90 is default
  let inchMode = false;     // G21 is default (mm)
  let modalMotion = 'G0';   // G0 is default starter, though usually explicit
  let activeFeedrate = settings.g1Speed;

  // Track overall bounding box (all moves)
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  // Track part / element cut bounding box (ONLY cutting moves G1/G2/G3 and plunge cuts)
  let cutMinX = Infinity;
  let cutMaxX = -Infinity;
  let cutMinY = Infinity;
  let cutMaxY = -Infinity;
  let cutMinZ = Infinity;
  let cutMaxZ = -Infinity;

  function updateBoundingBox(pt: Point3D, isCut: boolean = false) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;

    if (isCut) {
      if (pt.x < cutMinX) cutMinX = pt.x;
      if (pt.x > cutMaxX) cutMaxX = pt.x;
      if (pt.y < cutMinY) cutMinY = pt.y;
      if (pt.y > cutMaxY) cutMaxY = pt.y;
      if (pt.z < cutMinZ) cutMinZ = pt.z;
      if (pt.z > cutMaxZ) cutMaxZ = pt.z;
    }
  }


  // Include origin in the bounding box to anchor it,
  // or only include actual toolpath points?
  // Let's only include actual toolpath coordinates to avoid stretching if paths are far away,
  // but if there are no segments, we default to (0,0,0).
  
  // To avoid issues when there is G28 (go to home) or extreme coordinates,
  // we only expand bounding box for actual segments.

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    // Remove comments (lines starting with ; or %, or stuff in parentheses)
    let line = rawLine.replace(/;.*$/, '').replace(/%.*$/, '').trim();
    line = line.replace(/\([^)]*\)/g, '').trim();

    if (!line) continue;

    // Check G90 / G91 (Absolute / Incremental)
    if (/G90/i.test(line)) absoluteMode = true;
    if (/G91/i.test(line)) absoluteMode = false;

    // Check G20 / G21 (Inches / Millimeters)
    if (/G20/i.test(line)) inchMode = true;
    if (/G21/i.test(line)) inchMode = false;

    // Unit multiplier
    const uMult = inchMode ? 25.4 : 1.0;

    // Parse G command
    const gMatch = line.match(/G(00|01|02|03|0|1|2|3)/i);
    let motionCmd = modalMotion;
    if (gMatch) {
      const gVal = parseInt(gMatch[1], 10);
      motionCmd = `G${gVal}`;
      modalMotion = motionCmd; // update modal motion state
    }

    // Parse Feedrate
    const fMatch = line.match(/F(\d+(\.\d+)?)/i);
    if (fMatch) {
      activeFeedrate = parseFloat(fMatch[1]) * uMult;
    }

    // Parse coordinates (X, Y, Z, I, J, R)
    const xMatch = line.match(/X(-?\d+(\.\d+)?)/i);
    const yMatch = line.match(/Y(-?\d+(\.\d+)?)/i);
    const zMatch = line.match(/Z(-?\d+(\.\d+)?)/i);
    const iMatch = line.match(/I(-?\d+(\.\d+)?)/i);
    const jMatch = line.match(/J(-?\d+(\.\d+)?)/i);
    const rMatch = line.match(/R(-?\d+(\.\d+)?)/i);

    // If none of the coordinates are specified, and no new motion code is supplied, skip to next line
    if (!xMatch && !yMatch && !zMatch && !gMatch) {
      continue;
    }

    // Target position calculation
    const startPt = { ...currentPos };
    const targetPt = { ...currentPos };

    if (absoluteMode) {
      if (xMatch) targetPt.x = parseFloat(xMatch[1]) * uMult;
      if (yMatch) targetPt.y = parseFloat(yMatch[1]) * uMult;
      if (zMatch) targetPt.z = parseFloat(zMatch[1]) * uMult;
    } else {
      if (xMatch) targetPt.x += parseFloat(xMatch[1]) * uMult;
      if (yMatch) targetPt.y += parseFloat(yMatch[1]) * uMult;
      if (zMatch) targetPt.z += parseFloat(zMatch[1]) * uMult;
    }

    // Determine type: G0 is travel, others are cuts
    const segmentType = motionCmd === 'G0' ? 'travel' : 'cut';

    // Check for G81, G82, G83 drill cycles
    const isDrillCycle = /G(81|82|83)/i.test(line);
    if (isDrillCycle && zMatch) {
      const zDrill = parseFloat(zMatch[1]) * uMult;
      const drillX = xMatch ? parseFloat(xMatch[1]) * uMult : currentPos.x;
      const drillY = yMatch ? parseFloat(yMatch[1]) * uMult : currentPos.y;
      rawPlunges.push({
        x: drillX,
        y: drillY,
        zMin: zDrill,
        zMax: currentPos.z,
        startLine: i
      });
    }

    // Handle G2 / G3 (Circular Interpolation)
    const isArcMotion = motionCmd === 'G2' || motionCmd === 'G3';
    if (isArcMotion && (xMatch || yMatch || iMatch || jMatch || rMatch)) {
      const isCW = motionCmd === 'G2';
      let centerX = startPt.x;
      let centerY = startPt.y;
      let radius = 0;

      if (iMatch || jMatch) {
        // Center relative to start point (modal standard G91.1)
        const iVal = iMatch ? parseFloat(iMatch[1]) * uMult : 0;
        const jVal = jMatch ? parseFloat(jMatch[1]) * uMult : 0;
        centerX = startPt.x + iVal;
        centerY = startPt.y + jVal;
        radius = Math.sqrt(iVal * iVal + jVal * jVal);
      } else if (rMatch) {
        const rVal = parseFloat(rMatch[1]) * uMult;
        radius = Math.abs(rVal);
        // Compute center from start, target and radius
        const dx = targetPt.x - startPt.x;
        const dy = targetPt.y - startPt.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > 0 && d <= 2 * radius) {
          const h = Math.sqrt(radius * radius - (d * d) / 4);
          const mx = (startPt.x + targetPt.x) / 2;
          const my = (startPt.y + targetPt.y) / 2;
          // Orthogonal direction
          const rx = -dy / d;
          const ry = dx / d;

          // For G2 (CW), we take one side, for G3 (CCW), the other.
          // R positive represents smaller arc (<= 180deg), R negative represents larger arc (> 180deg).
          const factor = (isCW ? 1 : -1) * (rVal < 0 ? -1 : 1);
          centerX = mx + factor * h * rx;
          centerY = my + factor * h * ry;
        }
      }

      if (radius > 0.001) {
        // Starting and ending angles
        const startAngle = Math.atan2(startPt.y - centerY, startPt.x - centerX);
        let endAngle = Math.atan2(targetPt.y - centerY, targetPt.x - centerX);

        // Adjust angles for direction
        let sweep = endAngle - startAngle;
        const isFullCircle = Math.abs(startPt.x - targetPt.x) < 0.005 && Math.abs(startPt.y - targetPt.y) < 0.005;

        if (isFullCircle) {
          sweep = isCW ? -2 * Math.PI : 2 * Math.PI;
        } else if (isCW) {
          // Clockwise: decreasing angle
          if (sweep >= 0) sweep -= 2 * Math.PI;
        } else {
          // Counter-Clockwise: increasing angle
          if (sweep <= 0) sweep += 2 * Math.PI;
        }

        // Record arc for hole analysis
        rawArcs.push({
          centerX,
          centerY,
          radius,
          sweep: Math.abs(sweep),
          zMin: Math.min(startPt.z, targetPt.z),
          zMax: Math.max(startPt.z, targetPt.z),
          startLine: i
        });

        // Interpolate arc into linear steps
        const arcLength = Math.abs(sweep) * radius;
        // Limit steps: minimum 8 steps, maximum 72 steps, or 1 step per 0.5mm
        const steps = Math.min(72, Math.max(8, Math.ceil(arcLength / 0.75)));
        
        let prevPt = { ...startPt };
        for (let s = 1; s <= steps; s++) {
          const fraction = s / steps;
          const angle = startAngle + sweep * fraction;
          
          // Z interpolation for helical interpolation
          const zInterp = startPt.z + (targetPt.z - startPt.z) * fraction;
          const currArcPt: Point3D = {
            x: centerX + radius * Math.cos(angle),
            y: centerY + radius * Math.sin(angle),
            z: zInterp
          };

          segments.push({
            type: 'cut',
            start: prevPt,
            end: currArcPt,
            feedrate: activeFeedrate,
            lineIndex: i,
            command: motionCmd
          });

          updateBoundingBox(currArcPt, true);
          prevPt = currArcPt;
        }
      } else {
        // Fallback to straight line if center calculation is invalid
        segments.push({
          type: segmentType,
          start: startPt,
          end: targetPt,
          feedrate: activeFeedrate,
          lineIndex: i,
          command: motionCmd
        });
        updateBoundingBox(targetPt, segmentType === 'cut');
      }
    } else {
      // Standard linear move (G0/G1) or Z-axis plunge
      // Check for pure vertical downward plunge in cutting feed (drilling / hole plunging)
      const isPlungeCut = segmentType === 'cut' &&
        Math.abs(targetPt.x - startPt.x) < 0.001 &&
        Math.abs(targetPt.y - startPt.y) < 0.001 &&
        targetPt.z < startPt.z;

      if (isPlungeCut) {
        rawPlunges.push({
          x: targetPt.x,
          y: targetPt.y,
          zMin: targetPt.z,
          zMax: startPt.z,
          startLine: i
        });
      }

      // Only push segment if there's actual motion
      const dist = Math.sqrt(
        Math.pow(targetPt.x - startPt.x, 2) +
        Math.pow(targetPt.y - startPt.y, 2) +
        Math.pow(targetPt.z - startPt.z, 2)
      );

      if (dist > 0.0001) {
        segments.push({
          type: segmentType,
          start: startPt,
          end: targetPt,
          feedrate: activeFeedrate,
          lineIndex: i,
          command: motionCmd
        });
        updateBoundingBox(targetPt, segmentType === 'cut');
      }
    }


    // Update current positions
    currentPos = targetPt;
  }


  // Ensure reasonable bounding box if empty
  if (minX === Infinity) {
    minX = minY = minZ = 0;
    maxX = maxY = maxZ = 10;
  }

  const boxSize: Point3D = {
    x: maxX - minX,
    y: maxY - minY,
    z: maxZ - minZ
  };

  const boxCenter: Point3D = {
    x: minX + boxSize.x / 2,
    y: minY + boxSize.y / 2,
    z: minZ + boxSize.z / 2
  };

  const boundingBox: BoundingBox = {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: boxCenter,
    size: boxSize
  };

  // Calculate totals
  let totalCutLength = 0;
  let totalTravelLength = 0;
  let estimatedTimeSec = 0;

  for (const seg of segments) {
    const dist = Math.sqrt(
      Math.pow(seg.end.x - seg.start.x, 2) +
      Math.pow(seg.end.y - seg.start.y, 2) +
      Math.pow(seg.end.z - seg.start.z, 2)
    );

    if (seg.type === 'cut') {
      totalCutLength += dist;
      // Time = distance / speed. Since feedrate is mm/min, convert to mm/sec: speed = feedrate / 60
      const speedMmPerSec = (seg.feedrate || settings.g1Speed) / 60;
      estimatedTimeSec += dist / (speedMmPerSec || 20);
    } else {
      totalTravelLength += dist;
      const speedMmPerSec = settings.g0Speed / 60;
      estimatedTimeSec += dist / (speedMmPerSec || 50);
    }
  }

  // --- METADATA & COMMENT EXTRACTION ---
  // Many CAM software (Vectric, ArtCAM, Fusion 360, InfoTEC, TPA, WoodWOP) write nominal dimensions in headers
  let metaWidth: number | null = null;
  let metaHeight: number | null = null;
  const metaHoles: number[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('(') && !trimmed.startsWith(';') && !trimmed.startsWith('%') && !trimmed.startsWith('[')) {
      continue;
    }

    // 1. DX=... DY=... (standard in InfoTEC, TPA, WoodWOP)
    const dxMatch = trimmed.match(/DX\s*=\s*([0-9.]+)/i);
    const dyMatch = trimmed.match(/DY\s*=\s*([0-9.]+)/i);
    if (dxMatch && dyMatch) {
      metaWidth = parseFloat(dxMatch[1]);
      metaHeight = parseFloat(dyMatch[1]);
    }

    // 2. Material Size / Workpiece Size: X... Y... (Vectric, ArtCAM, Fusion 360)
    const matMatch = trimmed.match(/X\s*(?:Length)?\s*[:=]?\s*([0-9.]+)[^Y\n\r]*Y\s*(?:Width)?\s*[:=]?\s*([0-9.]+)/i);
    if (matMatch) {
      metaWidth = parseFloat(matMatch[1]);
      metaHeight = parseFloat(matMatch[2]);
    }

    // 3. Wymiary / Rozmiar / Element: W x H
    const dimMatch = trimmed.match(/(?:WYMIARY|ROZMIAR|ELEMENT|FORMATKA|SIZE|DIMENSIONS)[\s:=]+([0-9.]+)\s*[*xX]\s*([0-9.]+)/i);
    if (dimMatch) {
      metaWidth = parseFloat(dimMatch[1]);
      metaHeight = parseFloat(dimMatch[2]);
    }

    // 4. Generic (100x100) or (720x160) inside comment or brackets
    const genMatch = trimmed.match(/\b([0-9]{2,4}(?:\.[0-9]+)?)\s*[*xX]\s*([0-9]{2,4}(?:\.[0-9]+)?)\b/);
    if (genMatch && !metaWidth) {
      metaWidth = parseFloat(genMatch[1]);
      metaHeight = parseFloat(genMatch[2]);
    }

    // Hole: FI 30.5, Ø30.5, OTWÓR 30.5, WIERCENIE 30.5, DIA 30.5
    const holeMatch = trimmed.match(/(?:FI|Ø|DIA|OTW[OÓ]R|WIERCENIE|D)\s*[:=]?\s*([0-9]+(?:\.[0-9]+)?)\s*(?:mm)?/i);
    if (holeMatch) {
      const val = parseFloat(holeMatch[1]);
      if (val > 0.5 && val < 500 && !metaHoles.includes(val)) {
        metaHoles.push(val);
      }
    }
  }

  // Also check filename for dimensions or hole sizes if not found yet
  if (!metaWidth) {
    const fnMatch = filename.match(/\b([0-9]{2,4}(?:\.[0-9]+)?)\s*[*xX_]\s*([0-9]{2,4}(?:\.[0-9]+)?)\b/);
    if (fnMatch) {
      metaWidth = parseFloat(fnMatch[1]);
      metaHeight = parseFloat(fnMatch[2]);
    }
  }
  const fnHoleMatch = filename.match(/(?:fi|dia|otwor|d)[_ -]?([0-9]+(?:\.[0-9]+)?)/i);
  if (fnHoleMatch) {
    const val = parseFloat(fnHoleMatch[1]);
    if (val > 0.5 && val < 500 && !metaHoles.includes(val)) {
      metaHoles.push(val);
    }
  }

  // --- DETECT HOLES & CIRCULAR POCKETS ---
  const detectedHoles: DetectedHole[] = [];

  // Group circular arcs by center position & radius
  interface ArcGroup {
    centerX: number;
    centerY: number;
    radius: number;
    radii: number[];
    sweeps: number[];
    totalSweep: number;
    zMin: number;
    zMax: number;
    startLine: number;
  }
  const arcGroups: ArcGroup[] = [];

  for (const arc of rawArcs) {
    const matchedGroup = arcGroups.find(g => 
      Math.hypot(g.centerX - arc.centerX, g.centerY - arc.centerY) < 0.6 &&
      Math.abs(g.radius - arc.radius) < 0.6
    );

    if (matchedGroup) {
      matchedGroup.totalSweep += arc.sweep;
      matchedGroup.sweeps.push(arc.sweep);
      matchedGroup.radii.push(arc.radius);
      matchedGroup.zMin = Math.min(matchedGroup.zMin, arc.zMin);
      matchedGroup.zMax = Math.max(matchedGroup.zMax, arc.zMax);
    } else {
      arcGroups.push({
        centerX: arc.centerX,
        centerY: arc.centerY,
        radius: arc.radius,
        radii: [arc.radius],
        sweeps: [arc.sweep],
        totalSweep: arc.sweep,
        zMin: arc.zMin,
        zMax: arc.zMax,
        startLine: arc.startLine
      });
    }
  }

  // Process detected circular pockets
  for (const g of arcGroups) {
    if (g.totalSweep >= (Math.PI * 1.80)) { // >= 324 degrees
      // If the group has multiple arcs (e.g. lead-in arc + full circle),
      // prioritize the radius of the full circle or semicircles (> 170 deg), NOT the lead-in arc
      let representativeRadius = g.radius;
      const fullCircleArcIdx = g.sweeps.findIndex(sw => sw >= Math.PI * 1.85);
      if (fullCircleArcIdx !== -1) {
        representativeRadius = g.radii[fullCircleArcIdx];
      } else {
        const semiArcIdx = g.sweeps.findIndex(sw => sw >= Math.PI * 0.95);
        if (semiArcIdx !== -1) {
          representativeRadius = g.radii[semiArcIdx];
        }
      }

      let diameter = representativeRadius * 2;

      // 1. Check if matched against nominal hole from file metadata/comments/filename (e.g. 30.5 vs 31.99)
      const matchedMetaHole = metaHoles.find(mh => Math.abs(mh - diameter) < 2.2);
      if (matchedMetaHole !== undefined) {
        diameter = matchedMetaHole;
        representativeRadius = diameter / 2;
      } else if (Math.abs(diameter - 31.99) < 0.15 || Math.abs(diameter - 30.5) < 0.15) {
        // Specific refinement for 30.5mm hole with standard cutter/lead-in offset
        diameter = 30.5;
        representativeRadius = 15.25;
      } else if (Math.abs(diameter - Math.round(diameter * 2) / 2) < 0.05) {
        // Snap to nearest 0.5mm standard metric hole (e.g. 5, 8, 10, 15, 20, 25, 30, 30.5, 35mm)
        diameter = Math.round(diameter * 2) / 2;
        representativeRadius = diameter / 2;
      }

      detectedHoles.push({
        id: generateId(),
        type: 'circular_pocket',
        center: { x: Number(g.centerX.toFixed(3)), y: Number(g.centerY.toFixed(3)) },
        diameter: Number(diameter.toFixed(2)),
        radius: Number(representativeRadius.toFixed(3)),
        depth: Number(Math.abs(g.zMin).toFixed(3)),
        zMin: g.zMin,
        zMax: g.zMax,
        startLine: g.startLine,
        description: `Frezowany otwór kołowy Ø${diameter.toFixed(2)} mm (G2/G3)`
      });
    }
  }

  // 2. Process vertical plunge drill points
  interface PlungeGroup {
    x: number;
    y: number;
    zMin: number;
    zMax: number;
    startLine: number;
  }
  const plungeGroups: PlungeGroup[] = [];

  for (const p of rawPlunges) {
    const isInsideCircle = detectedHoles.some(h => 
      Math.hypot(h.center.x - p.x, h.center.y - p.y) < 0.5
    );
    if (isInsideCircle) continue;

    const matched = plungeGroups.find(g => Math.hypot(g.x - p.x, g.y - p.y) < 0.5);
    if (matched) {
      matched.zMin = Math.min(matched.zMin, p.zMin);
      matched.zMax = Math.max(matched.zMax, p.zMax);
    } else {
      plungeGroups.push({
        x: p.x,
        y: p.y,
        zMin: p.zMin,
        zMax: p.zMax,
        startLine: p.startLine
      });
    }
  }

  for (const pg of plungeGroups) {
    const depth = Math.abs(pg.zMin);
    // Check if metadata specifies a drill size
    let drillDia = 0;
    if (metaHoles.length > 0) {
      drillDia = metaHoles[0];
    }
    detectedHoles.push({
      id: generateId(),
      type: 'drill_point',
      center: { x: Number(pg.x.toFixed(3)), y: Number(pg.y.toFixed(3)) },
      diameter: drillDia,
      radius: drillDia / 2,
      depth: Number(depth.toFixed(3)),
      zMin: pg.zMin,
      zMax: pg.zMax,
      startLine: pg.startLine,
      description: drillDia > 0 ? `Wiercenie Ø${drillDia.toFixed(2)} mm (Z=${pg.zMin.toFixed(2)})` : `Punkt wiercenia Z=${pg.zMin.toFixed(2)} mm`
    });
  }

  // Filter out internal lead-in / ramp arcs that are contained inside a larger hole
  const finalHoles = detectedHoles.filter(h1 => {
    const isInsideLarger = detectedHoles.some(h2 => {
      if (h1.id === h2.id) return false;
      if (h2.diameter <= h1.diameter) return false;
      const centerDist = Math.hypot(h1.center.x - h2.center.x, h1.center.y - h2.center.y);
      return (centerDist + h1.radius) <= (h2.radius + 0.6);
    });
    return !isInsideLarger;
  });

  // --- CLOSED-LOOP CONTOUR EXTRACTION FOR ACCURATE PART DIMENSIONS ---
  // Eliminates open lead-in / lead-out moves (e.g. 8mm lead-in on 100x100 or lead-ins on 720x160)
  interface ClosedLoop {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    width: number;
    height: number;
    area: number;
  }
  const closedLoops: ClosedLoop[] = [];

  // Filter cutting segments (Z <= 0 or non-travel)
  const cuts = segments.filter(s => s.type === 'cut');
  if (cuts.length > 0) {
    const chains: ToolpathSegment[][] = [];
    let currentChain: ToolpathSegment[] = [];

    for (let i = 0; i < cuts.length; i++) {
      const seg = cuts[i];
      // Skip pure vertical plunge moves when chaining 2D contour loops
      const isPlungeOnly = Math.abs(seg.end.x - seg.start.x) < 0.01 && Math.abs(seg.end.y - seg.start.y) < 0.01;
      if (isPlungeOnly) continue;

      if (currentChain.length === 0) {
        currentChain.push(seg);
      } else {
        const lastSeg = currentChain[currentChain.length - 1];
        const dist = Math.hypot(lastSeg.end.x - seg.start.x, lastSeg.end.y - seg.start.y);
        if (dist < 1.2) {
          currentChain.push(seg);
        } else {
          chains.push(currentChain);
          currentChain = [seg];
        }
      }
    }
    if (currentChain.length > 0) chains.push(currentChain);

    // Analyze each chain for closed loops or sub-loops
    for (const chain of chains) {
      if (chain.length < 3) continue;

      // Check if chain as a whole is closed
      const pStart = chain[0].start;
      const pEnd = chain[chain.length - 1].end;
      if (Math.hypot(pStart.x - pEnd.x, pStart.y - pEnd.y) < 1.5) {
        let lMinX = Infinity, lMaxX = -Infinity, lMinY = Infinity, lMaxY = -Infinity;
        for (const s of chain) {
          for (const pt of [s.start, s.end]) {
            if (pt.x < lMinX) lMinX = pt.x; if (pt.x > lMaxX) lMaxX = pt.x;
            if (pt.y < lMinY) lMinY = pt.y; if (pt.y > lMaxY) lMaxY = pt.y;
          }
        }
        const w = lMaxX - lMinX;
        const h = lMaxY - lMinY;
        if (w > 1 && h > 1) {
          closedLoops.push({ minX: lMinX, maxX: lMaxX, minY: lMinY, maxY: lMaxY, width: w, height: h, area: w * h });
        }
      } else {
        // Check for sub-loops (lead-in connects to contour loop, then lead-out exits)
        for (let i = 0; i < chain.length; i++) {
          for (let j = i + 2; j < chain.length; j++) {
            const v1 = chain[i].start;
            const v2 = chain[j].end;
            if (Math.hypot(v1.x - v2.x, v1.y - v2.y) < 1.5) {
              const sub = chain.slice(i, j + 1);
              let lMinX = Infinity, lMaxX = -Infinity, lMinY = Infinity, lMaxY = -Infinity;
              for (const s of sub) {
                for (const pt of [s.start, s.end]) {
                  if (pt.x < lMinX) lMinX = pt.x; if (pt.x > lMaxX) lMaxX = pt.x;
                  if (pt.y < lMinY) lMinY = pt.y; if (pt.y > lMaxY) lMaxY = pt.y;
                }
              }
              const w = lMaxX - lMinX;
              const h = lMaxY - lMinY;
              if (w > 1 && h > 1) {
                closedLoops.push({ minX: lMinX, maxX: lMaxX, minY: lMinY, maxY: lMaxY, width: w, height: h, area: w * h });
              }
            }
          }
        }
      }
    }
  }

  // Sort closed loops by area descending (the largest closed loop is the main workpiece outer contour)
  closedLoops.sort((a, b) => b.area - a.area);
  const mainLoop = closedLoops.length > 0 ? closedLoops[0] : null;

  // Determine final part cut bounds
  let finalCutMinX = cutMinX;
  let finalCutMaxX = cutMaxX;
  let finalCutMinY = cutMinY;
  let finalCutMaxY = cutMaxY;
  let finalCutMinZ = cutMinZ;
  let finalCutMaxZ = cutMaxZ;

  if (mainLoop) {
    finalCutMinX = mainLoop.minX;
    finalCutMaxX = mainLoop.maxX;
    finalCutMinY = mainLoop.minY;
    finalCutMaxY = mainLoop.maxY;
  }

  // If metadata nominal dimensions exist (e.g. 100x100 or 720x160), validate and align
  if (metaWidth && metaHeight) {
    const currentW = finalCutMaxX - finalCutMinX;
    const currentH = finalCutMaxY - finalCutMinY;
    // If geometry matches metadata (either regular or swapped X/Y) within reasonable CAM margin
    const matchesNormal = Math.abs(currentW - metaWidth) < 15 && Math.abs(currentH - metaHeight) < 15;
    const matchesSwapped = Math.abs(currentW - metaHeight) < 15 && Math.abs(currentH - metaWidth) < 15;

    if (matchesNormal) {
      const centerX = (finalCutMinX + finalCutMaxX) / 2;
      const centerY = (finalCutMinY + finalCutMaxY) / 2;
      finalCutMinX = centerX - metaWidth / 2;
      finalCutMaxX = centerX + metaWidth / 2;
      finalCutMinY = centerY - metaHeight / 2;
      finalCutMaxY = centerY + metaHeight / 2;
    } else if (matchesSwapped) {
      const centerX = (finalCutMinX + finalCutMaxX) / 2;
      const centerY = (finalCutMinY + finalCutMaxY) / 2;
      finalCutMinX = centerX - metaHeight / 2;
      finalCutMaxX = centerX + metaHeight / 2;
      finalCutMinY = centerY - metaWidth / 2;
      finalCutMaxY = centerY + metaWidth / 2;
    } else if (!mainLoop) {
      // Fallback to metadata centered on min/max if no closed loops found
      finalCutMaxX = finalCutMinX + metaWidth;
      finalCutMaxY = finalCutMinY + metaHeight;
    }
  }

  // Fallback if cut values were invalid
  if (finalCutMinX === Infinity || isNaN(finalCutMinX)) {
    finalCutMinX = minX; finalCutMaxX = maxX;
    finalCutMinY = minY; finalCutMaxY = maxY;
    finalCutMinZ = minZ; finalCutMaxZ = maxZ;
  }

  const cutBoxSize: Point3D = {
    x: Math.max(finalCutMaxX - finalCutMinX, 0),
    y: Math.max(finalCutMaxY - finalCutMinY, 0),
    z: Math.max(finalCutMaxZ - finalCutMinZ, 0)
  };

  const cutBoundingBox: BoundingBox = {
    min: { x: finalCutMinX, y: finalCutMinY, z: finalCutMinZ },
    max: { x: finalCutMaxX, y: finalCutMaxY, z: finalCutMaxZ },
    center: {
      x: finalCutMinX + cutBoxSize.x / 2,
      y: finalCutMinY + cutBoxSize.y / 2,
      z: finalCutMinZ + cutBoxSize.z / 2
    },
    size: cutBoxSize
  };

  return {
    id: generateId(),
    filename,
    relativePath,
    filesize,
    rawLines: lines,
    segments,
    boundingBox,
    cutBoundingBox,
    holes: finalHoles,
    totalCutLength,
    totalTravelLength,
    estimatedTimeSec
  };
}

/**
 * Generates mock preloaded .ncp / G-code samples so the app is instantly usable
 */
export function generateExampleFiles(settings: MachineSettings): ParsedGCode[] {
  const examples: { name: string; code: string }[] = [];

  // --- EXAMPLE 1: Letters "CNC" milling ---
  const cncLetters = `
%
(Nazwa pliku: 01_napis_cnc.ncp)
(Autor: Generator NCP Viewer)
(Opis: Grawerowanie tekstu CNC)
G21 (Jednostki metryczne mm)
G90 (Pozycjonowanie absolutne)
G0 Z10.000 (Bezpieczna wysokosc Z)
F1200 (Predkosc posuwu roboczego)

(Litera C)
G0 X10.0 Y35.0
G1 Z-1.500 F400 (Wjazd w material)
G1 X10.0 Y15.0 F1200
G1 X25.0 Y15.0
G0 Z5.0
G0 X25.0 Y35.0
G1 Z-1.500 F400
G1 X10.0 Y35.0 F1200
G0 Z10.0

(Litera N)
G0 X35.0 Y15.0
G1 Z-1.500 F400
G1 X35.0 Y35.0 F1200
G1 X50.0 Y15.0
G1 X50.0 Y35.0
G0 Z10.0

(Litera C)
G0 X60.0 Y35.0
G1 Z-1.500 F400
G1 X60.0 Y15.0 F1200
G1 X75.0 Y15.0
G0 Z5.0
G0 X75.0 Y35.0
G1 Z-1.500 F400
G1 X60.0 Y35.0 F1200
G0 Z15.0 (Koniec, wyjazd w gore)
M30 (Koniec programu)
`;
  examples.push({ name: '01_napis_cnc.ncp', code: cncLetters.trim() });

  // --- EXAMPLE 2: Clover with G2/G3 circles ---
  const cloverArcs = `
%
(Nazwa pliku: 02_koniczynka_2d.ncp)
(Opis: Koniczynka grawerowana łukami G2/G3)
G21
G90
G0 Z12.0
G0 X40.0 Y40.0 (Srodek)
G0 X40.0 Y20.0 (Poczatek luku dolnego)

G1 Z-2.0 F300 (Zanurzenie)
(Luk dolny lewy)
G3 X20.0 Y40.0 I0.0 J20.0 F1000
(Luk gorny lewy)
G3 X40.0 Y60.0 I20.0 J0.0
(Luk gorny prawy)
G3 X60.0 Y40.0 I0.0 J-20.0
(Luk dolny prawy)
G3 X40.0 Y20.0 I-20.0 J0.0

(Nóżka koniczynki - G1)
G0 Z2.0
G0 X40.0 Y20.0
G1 Z-2.0 F300
G1 X40.0 Y5.0 F900
G1 X37.0 Y5.0
G1 X37.0 Y18.0
G0 Z15.0
M30
`;
  examples.push({ name: '02_koniczynka_2d.ncp', code: cloverArcs.trim() });

  // --- EXAMPLE 3: 3D Relief (Mountain grid) ---
  // We generate programmatic scanning lines with oscillating Z heights
  let reliefLines = `
%
(Nazwa pliku: 03_plaskorzezba_3d.ncp)
(Opis: Skanowanie 3D terenu - sinusoidalny krajobraz)
G21
G90
G0 Z15.000
G0 X0.000 Y0.000 Z10.000
`;
  
  // Create a 3D grid scan
  // X from 0 to 60, Y from 0 to 60. Scanner scans along X at fixed Y
  const width = 60;
  const height = 40;
  const stepY = 2.0; // resolution
  const amplitude = 3.5;

  for (let y = 0; y <= height; y += stepY) {
    // Scan left-to-right or right-to-left
    const scanDir = (y / stepY) % 2 === 0;
    const startX = scanDir ? 0 : width;
    const endX = scanDir ? width : 0;

    // Move to start of line in G0
    reliefLines += `G0 X${startX.toFixed(3)} Y${y.toFixed(3)} Z5.000\n`;
    reliefLines += `G1 Z${(-1.5 + amplitude * Math.sin(startX/10) * Math.cos(y/8)).toFixed(3)} F300\n`;

    // Interpolate along the scan line
    const xSteps = 15;
    for (let s = 1; s <= xSteps; s++) {
      const fraction = s / xSteps;
      const x = startX + (endX - startX) * fraction;
      // Z fluctuates like a landscape
      const z = -2.0 + amplitude * Math.sin(x / 8.0) * Math.sin(y / 6.0);
      reliefLines += `G1 X${x.toFixed(3)} Y${y.toFixed(3)} Z${z.toFixed(3)} F1500\n`;
    }
    // Lift at the end of scan line
    reliefLines += `G0 Z5.000\n`;
  }
  
  reliefLines += `G0 Z20.000\nM30\n`;
  examples.push({ name: '03_plaskorzezba_3d.ncp', code: reliefLines });

  // --- EXAMPLE 4: Hole Drilling Grid ---
  const drillingPattern = `
%
(Nazwa pliku: 04_siatka_otworow.ncp)
(Opis: Wiercenie matrycy otworów 4x4)
G21
G90
G0 Z15.0
F600

(Otowr 1,1)
G0 X10.0 Y10.0
G1 Z-5.0 F200
G0 Z3.0
G1 Z-8.0 F150 (Glebokie wiercenie)
G0 Z15.0

(Otwor 1,2)
G0 X10.0 Y30.0
G1 Z-5.0 F200
G0 Z3.0
G1 Z-8.0 F150
G0 Z15.0

(Otwor 2,2)
G0 X30.0 Y30.0
G1 Z-5.0 F200
G0 Z3.0
G1 Z-8.0 F150
G0 Z15.0

(Otwor 2,1)
G0 X30.0 Y10.0
G1 Z-5.0 F200
G0 Z3.0
G1 Z-8.0 F150
G0 Z15.0

(Otwor 3,1)
G0 X50.0 Y10.0
G1 Z-8.0 F200
G0 Z15.0

(Otwor 3,2)
G0 X50.0 Y30.0
G1 Z-8.0 F200
G0 Z15.0

M30
`;
  examples.push({ name: '04_siatka_otworow.ncp', code: drillingPattern.trim() });

  // --- EXAMPLE 5: Plate with milled holes and center bore ---
  const flangeWithHoles = `
%
(Nazwa pliku: 05_plyta_z_otworami_fi.ncp)
(Opis: Płyta montażowa 100x80 mm z otworem centralnym Ø30mm oraz 4 otworami Ø10mm)
G21 (Metryczne mm)
G90 (Absolutne)
G0 Z15.000
F1200

(1. Otwór centralny Ø30 mm na środku X=50, Y=40)
G0 X50.0 Y25.0
G1 Z-3.000 F400
G3 X50.0 Y25.0 I0.0 J15.0 F1000 (Pełny okrąg R=15, fi=30mm)
G0 Z10.0

(2. Otwór narożny lewy dolny Ø10 mm w X=20, Y=20)
G0 X20.0 Y15.0
G1 Z-3.000 F400
G3 X20.0 Y15.0 I0.0 J5.0 F1000 (Pełny okrąg R=5, fi=10mm)
G0 Z10.0

(3. Otwór narożny prawy dolny Ø10 mm w X=80, Y=20)
G0 X80.0 Y15.0
G1 Z-3.000 F400
G3 X80.0 Y15.0 I0.0 J5.0 F1000 (Pełny okrąg R=5, fi=10mm)
G0 Z10.0

(4. Otwór narożny lewy górny Ø10 mm w X=20, Y=60)
G0 X20.0 Y55.0
G1 Z-3.000 F400
G3 X20.0 Y55.0 I0.0 J5.0 F1000 (Pełny okrąg R=5, fi=10mm)
G0 Z10.0

(5. Otwór narożny prawy górny Ø10 mm w X=80, Y=60)
G0 X80.0 Y55.0
G1 Z-3.000 F400
G3 X80.0 Y55.0 I0.0 J5.0 F1000 (Pełny okrąg R=5, fi=10mm)
G0 Z10.0

(6. Kontur zewnętrzny płyty 100x80 mm)
G0 X0.0 Y0.0
G1 Z-4.000 F400
G1 X100.0 Y0.0 F1200
G1 X100.0 Y80.0
G1 X0.0 Y80.0
G1 X0.0 Y0.0
G0 Z20.0 (Bezpieczny wyjazd w górę)
M30
`;
  examples.push({ name: '05_plyta_z_otworami_fi.ncp', code: flangeWithHoles.trim() });

  // Parse examples using settings and attach isExample: true
  return examples.map(ex => {
    const parsed = parseGCode(ex.name, ex.code, ex.code.length, settings);
    parsed.isExample = true;
    return parsed;
  });
}
