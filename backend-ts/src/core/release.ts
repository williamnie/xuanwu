/** 编译后 import.meta.dir 在 Bun 的虚拟文件系统里，外带的文件只认程序身边那份。 */
export const packaged = Bun.main.startsWith("/$bunfs/");
