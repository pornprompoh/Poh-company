import type { DeskPosition } from '@poh-company/shared';

export const TILE_WIDTH = 104;
export const TILE_HEIGHT = 52;

export interface IsoPoint {
  readonly x: number;
  readonly y: number;
}

export interface GridBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface WorldScreenBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
}

export function gridToIso(gridX: number, gridY: number): IsoPoint {
  return {
    x: (gridX - gridY) * (TILE_WIDTH / 2),
    y: (gridX + gridY) * (TILE_HEIGHT / 2),
  };
}

export function isoToGrid(screenX: number, screenY: number): DeskPosition {
  const halfW = TILE_WIDTH / 2;
  const halfH = TILE_HEIGHT / 2;
  return {
    x: (screenX / halfW + screenY / halfH) / 2,
    y: (screenY / halfH - screenX / halfW) / 2,
  };
}

export function computeIsoDepth(gridX: number, gridY: number, layerOffset = 0): number {
  return Math.round((gridX + gridY) * 100 + layerOffset);
}

export function computeGridDistance(a: DeskPosition, b: DeskPosition): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function computeGridBounds(
  positions: readonly DeskPosition[],
  paddingTiles = 2,
): GridBounds {
  if (positions.length === 0) {
    return {
      minX: 0,
      maxX: 6,
      minY: 0,
      maxY: 6,
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pos of positions) {
    if (pos.x < minX) minX = pos.x;
    if (pos.x > maxX) maxX = pos.x;
    if (pos.y < minY) minY = pos.y;
    if (pos.y > maxY) maxY = pos.y;
  }

  return {
    minX: Math.floor(minX) - paddingTiles,
    maxX: Math.ceil(maxX) + paddingTiles,
    minY: Math.floor(minY) - paddingTiles,
    maxY: Math.ceil(maxY) + paddingTiles,
  };
}

export function computeWorldScreenBounds(bounds: GridBounds): WorldScreenBounds {
  const corners = [
    gridToIso(bounds.minX, bounds.minY),
    gridToIso(bounds.maxX + 1, bounds.minY),
    gridToIso(bounds.minX, bounds.maxY + 1),
    gridToIso(bounds.maxX + 1, bounds.maxY + 1),
  ];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const corner of corners) {
    if (corner.x < minX) minX = corner.x;
    if (corner.x > maxX) maxX = corner.x;
    if (corner.y < minY) minY = corner.y;
    if (corner.y > maxY) maxY = corner.y;
  }

  // Account for vertical sprite headroom & desk height
  const paddedMinX = minX - TILE_WIDTH * 0.75;
  const paddedMaxX = maxX + TILE_WIDTH * 0.75;
  const paddedMinY = minY - TILE_HEIGHT * 2.2;
  const paddedMaxY = maxY + TILE_HEIGHT * 1.4;

  const width = Math.max(1, paddedMaxX - paddedMinX);
  const height = Math.max(1, paddedMaxY - paddedMinY);

  return {
    minX: paddedMinX,
    maxX: paddedMaxX,
    minY: paddedMinY,
    maxY: paddedMaxY,
    width,
    height,
    centerX: (paddedMinX + paddedMaxX) / 2,
    centerY: (paddedMinY + paddedMaxY) / 2,
  };
}
