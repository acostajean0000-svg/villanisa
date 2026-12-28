/**
 * Datos de la casa que se repiten por todo el sitio.
 *
 * La portada decía "27 años" (calculado) y el pie "más de 25" (escrito a
 * mano). Se calcula una sola vez aquí, y todas las páginas dicen lo mismo.
 */
export const FUNDACION = 1999;
export const ANOS = new Date().getFullYear() - FUNDACION;
