/**
 * Correcciones a lo que llega del CRM, solo para mostrarlo.
 *
 * No toca AlterEstate: el dato de origen sigue igual y conviene arreglarlo
 * allá. Esto evita que el visitante vea el error mientras tanto.
 *
 * Es una lista corta de errores vistos en el sitio, no un corrector general:
 * cambiar palabras a ciegas en nombres propios haría más daño que el error.
 * Los slugs no cambian, porque slugify() ya ignora las tildes.
 */
const REGLAS: Array<[RegExp, string]> = (
  [
    // Lugares
    ['Higuey', 'Higüey'],
    ['La Cienaga', 'La Ciénaga'],
    ['Las Americas', 'Las Américas'],
    ['Bavaro', 'Bávaro'],
    ['Punta cana', 'Punta Cana'],
    ['Av\\. Ecologica', 'Av. Ecológica'],
    ['Prolongacion', 'Prolongación'],
    ['Urbanización Fernandez', 'Urbanización Fernández'],
    ['majluyas', 'Majluta'],
    ['en santiago', 'en Santiago'],
    // Títulos
    ['NUTVO', 'NUEVO'],
    ['Aun estas a Tiempo', 'Aún estás a tiempo'],
    ['Apartarmento', 'Apartamento'],
    ['Disponoibles', 'Disponibles'],
    ['Ultimas', 'Últimas'],
    ['Corazon', 'Corazón'],
    ['al Paraiso', 'al Paraíso'],
    // Biografías
    ['villanida group', 'Villanisa Group'],
    ['especilizada', 'especializada'],
    ['objectivos', 'objetivos'],
    ['cuateo \\(4\\)', 'cuatro (4)'],
    ['inmoviliarios', 'inmobiliarios'],
    ['acompanarte', 'acompañarte'],
    ['dedicacion', 'dedicación'],
    ['pasion por', 'pasión por'],
    ['tu desición', 'tu decisión'],
    ['Mi enfoque esta en', 'Mi enfoque está en'],
    ['Contactame', 'Contáctame'],
  ] as Array<[string, string]>
  // \b no entiende las letras con tilde: se usan límites Unicode.
).map(([mal, bien]) => [new RegExp(`(?<![\\p{L}\\p{N}])${mal}(?![\\p{L}\\p{N}])`, 'gu'), bien]);

export function corregir<T extends string | null | undefined>(texto: T): T {
  if (!texto) return texto;
  let t: string = texto;
  for (const [mal, bien] of REGLAS) t = t.replace(mal, bien);
  return t as T;
}
