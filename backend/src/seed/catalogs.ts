/**
 * Catálogos de arranque del área Lavandería: los mismos con los que se armó y
 * probó la bitácora. Los clientes no van aquí (son datos del cliente y el repo
 * es público): se cargan de data/clientes.json si existe.
 */
export const LAUNDRY_CATALOGS = {
    categories: ["Empaque incorrecto", "Faltante o sobrante", "Orden y limpieza", "Prenda dañada", "Prenda de otro cliente", "Prenda manchada"],
    actionTypes: [
        "Retroalimentación",
        "Capacitar al personal",
        "Revisar",
        "Informar",
        "Dar seguimiento con cliente",
        "Protocolo de prenda dañada en proceso",
        "Protocolo de Prenda con Cond. Defectuosa",
        "Protocolo de Servicio No Realizado",
    ],
    departments: ["Lavado", "Tomboleado", "Planchado", "Doblado", "Empaque", "Ruta", "Todas las áreas"],
};
