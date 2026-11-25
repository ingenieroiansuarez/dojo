import QRCode from 'qrcode';

/**
 * QR rendering behind one function so pages do not depend on the library. Error correction M,
 * 4-module quiet zone, dark on light so phone cameras read it in either theme.
 */
export async function qrSvg(text: string): Promise<string> {
  return QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 4,
    color: { dark: '#000000', light: '#ffffff' },
  });
}
