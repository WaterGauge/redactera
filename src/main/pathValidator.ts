import path from 'path';

export interface WriteTarget {
  readonly filePath: string;
  readonly realParent: string;
}

export interface PathValidator {
  resolveUserPath(filePath: string): string | null;
  addAllowedPath(filePath: string): string | null;
  revokePath(filePath: string): void;
  setWriteTarget(target: WriteTarget): void;
  clearWriteTarget(): void;
  claimWriteTarget(filePath: string | null): WriteTarget | null;
  isResolvedPathAllowed(resolvedPath: string | null): boolean;
  isPathInsideDirectory(filePath: string, directory: string): boolean;
  getDraggedFilesDirectory(tempRoot: string): string;
}

export function resolveUserPath(filePath: string): string | null {
  if (typeof filePath !== 'string') {
    return null;
  }

  if (!filePath.trim() || filePath.includes('\0')) {
    return null;
  }

  return path.resolve(filePath);
}

export function isPathInsideDirectory(filePath: string, directory: string): boolean {
  const resolvedFilePath = path.resolve(filePath);
  const resolvedDirectory = path.resolve(directory);
  const relativePath = path.relative(resolvedDirectory, resolvedFilePath);
  return relativePath === '' || (!relativePath.startsWith('..') && !path.isAbsolute(relativePath));
}

export function createPathValidator(): PathValidator {
  const allowedPaths = new Set<string>();
  let writeTarget: WriteTarget | null = null;

  const addAllowedPath = (filePath: string): string | null => {
    const resolvedPath = resolveUserPath(filePath);
    if (!resolvedPath) {
      return null;
    }

    allowedPaths.add(resolvedPath);
    return resolvedPath;
  };


  return {
    resolveUserPath,
    addAllowedPath,
    revokePath(filePath) { allowedPaths.delete(filePath); },
    setWriteTarget(target: WriteTarget): void {
      writeTarget = { ...target };
    },
    clearWriteTarget(): void {
      writeTarget = null;
    },
    claimWriteTarget(filePath: string | null): WriteTarget | null {
      if (!filePath || !writeTarget || resolveUserPath(filePath) !== writeTarget.filePath) return null;
      const claimed = writeTarget;
      writeTarget = null;
      return claimed;
    },
    isResolvedPathAllowed(resolvedPath: string | null): boolean {
      return !!resolvedPath && allowedPaths.has(resolvedPath);
    },
    isPathInsideDirectory,
    getDraggedFilesDirectory(tempRoot: string): string {
      return path.resolve(tempRoot, 'pdf-desensitization');
    },
  };
}
