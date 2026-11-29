// Whether KCord runs with administrator rights. On a PC where KCord was set to
// "Run this program as an administrator", Windows Graphics Capture answered
// "access denied" to it while a normal process captured the same screens and
// windows. The page needs to know in order to tell the person what to change.

/** True or false on Windows; false elsewhere. Throws when Windows cannot be asked. */
function isElevated({ platform = process.platform, loadKoffi = () => require("koffi") } = {}) {
  if (platform !== "win32") return false;
  const shell32 = loadKoffi().load("shell32.dll");
  return shell32.func("int __stdcall IsUserAnAdmin()")() !== 0;
}

module.exports = { isElevated };
