/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface ToolpathSegment {
  type: 'cut' | 'travel'; // 'cut' corresponds to G1/G2/G3, 'travel' to G0
  start: Point3D;
  end: Point3D;
  feedrate: number;
  lineIndex: number; // 0-based index of the raw line of code
  command: string;   // e.g. "G0", "G1", "G2", "G3"
}

export interface BoundingBox {
  min: Point3D;
  max: Point3D;
  center: Point3D;
  size: Point3D;
}

export interface DetectedHole {
  id: string;
  type: 'circular_pocket' | 'drill_point'; // circular interpolation G2/G3 or vertical plunge/canned cycle
  center: { x: number; y: number };
  diameter: number; // in mm
  radius: number;   // in mm
  depth: number;    // plunge depth from Z zero
  zMin: number;
  zMax: number;
  startLine: number;
  description: string;
}

export interface ParsedGCode {
  id: string; // unique ID for state management
  filename: string;
  relativePath?: string; // relative path/folder when loaded from directory
  filesize: number; // in bytes
  rawLines: string[];
  segments: ToolpathSegment[];
  boundingBox: BoundingBox;        // Overall bounding box
  cutBoundingBox: BoundingBox;     // Pure cutting/part bounding box (G1/G2/G3 geometry)
  holes?: DetectedHole[];
  totalCutLength: number; // in mm
  totalTravelLength: number; // in mm
  estimatedTimeSec: number;
  isExample?: boolean;
}


export interface MachineSettings {
  g0Speed: number; // rapid speed in mm/min (default: 3000)
  g1Speed: number; // standard cutting speed in mm/min (default: 1200)
  zSpeed: number;  // Z axis plunge speed in mm/min (default: 400)
}

export type ViewOrientation = '3d' | 'xy' | 'xz' | 'yz';

