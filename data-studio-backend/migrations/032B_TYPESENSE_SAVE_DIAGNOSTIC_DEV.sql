CREATE OR ALTER PROCEDURE dbo.spRptBillingDetailGuarantor
(
    @RegistrationNoList VARCHAR(500),
    @DownPayment MONEY,
    @PaymentAmount MONEY,
    @Promo VARCHAR(300) = '',
    @DiskonPembayaran MONEY = 0
)
AS
BEGIN
    SET NOCOUNT ON;

    ------------------------------------------------------------
    -- 1. FILTER REGISTRATION
    ------------------------------------------------------------
    SELECT DISTINCT
        LTRIM(RTRIM(value)) AS RegistrationNo
    INTO #RegistrationFilter
    FROM STRING_SPLIT(@RegistrationNoList, ',')
    WHERE LTRIM(RTRIM(value)) <> '';

    ------------------------------------------------------------
    -- 2. DATA APOTIK
    -- Pertahankan kolom seperti prosedur original
    ------------------------------------------------------------
    SELECT
        m.RegistrationNo,
        q.TransactionNo,
        '999' AS kode,
        q.ExecutionDate,
        o.ItemID,

        (p.ResultQty * p.Price) - p.DiscountAmount
            AS AmountDetail,

        p.ResultQty AS dua,
        p.Price AS tiga,
        p.DiscountAmount AS empat,

        (p.ResultQty * p.Price) - p.DiscountAmount
            AS total,

        NULL AS lima,
        NULL AS enam,

        '- ' + o.ItemName + ' (' +
        CAST(
            CAST(p.ResultQty AS DECIMAL(18,0))
            AS VARCHAR
        ) + ' ' + p.srItemUnit + ')' AS ItemName,

        '' AS tujuh

    INTO #tempApotik

    FROM TransPrescription m

    LEFT JOIN TransPrescription n
        ON n.ReferenceNo = m.PrescriptionNo
        AND n.IsApproval = 1
        AND n.IsVoid = 0
        AND n.IsBillProceed = 1

    LEFT JOIN TransPrescriptionItem p
        ON m.PrescriptionNo = p.PrescriptionNo

    LEFT JOIN Item o
        ON o.ItemID = p.ItemID

    LEFT JOIN TransCharges q
        ON q.ReferenceNo = m.PrescriptionNo

    WHERE
        m.ReferenceNo = ''
        AND m.IsApproval = 1
        AND m.IsVoid = 0
        AND m.IsBillProceed = 1
        AND n.PrescriptionNo IS NULL
        AND m.RegistrationNo IN
        (
            SELECT RegistrationNo
            FROM #RegistrationFilter
        );

    ------------------------------------------------------------
    -- 3. DATA OPTIK
    ------------------------------------------------------------
    SELECT *
    INTO #tempOptik
    FROM vwTransaksiOptik a
    WHERE a.RegistrationNo IN
    (
        SELECT RegistrationNo
        FROM #RegistrationFilter
    );

    ------------------------------------------------------------
    -- 4. DATA REFERENSI HEADER FARMASI
    --
    -- Satu transaksi farmasi = satu header.
    -- Tidak bergantung pada transaksi tindakan.
    ------------------------------------------------------------
    SELECT
        RegistrationNo,
        TransactionNo,
        MIN(ExecutionDate) AS FirstExecutionDate

    INTO #FarmasiSort

    FROM #tempApotik

    WHERE TransactionNo IS NOT NULL

    GROUP BY
        RegistrationNo,
        TransactionNo;

    ------------------------------------------------------------
    -- 5. TRANSAKSI UTAMA
    ------------------------------------------------------------
    SELECT
        a.RegistrationNo,
        a.TransactionNo,
        a.SequenceNo,
        a.ExecutionDate,
        a.ItemID,

        CAST(NULL AS MONEY) AS AmountDetail,

        a.ChargeQuantity,
        a.Price AS Harga,
        a.DiscountAmount,

        (a.Price * a.ChargeQuantity)
            - a.DiscountAmount AS total,

        '00' AS Urut,

        a.ExecutionDate AS TransactionDate,

        c.ItemName AS ItemNameAwal,

        '' AS ParamedicName,

        ISNULL(0,0) AS additionaltariff

    INTO #temp

    FROM vwRegistrationTransaction a

    LEFT JOIN
    (
        SELECT
            TransactionNo,
            SequenceNo,
            COUNT(TariffComponentID) AS jumlah

        FROM TransChargesItemComp

        GROUP BY
            TransactionNo,
            SequenceNo
    ) b
        ON b.TransactionNo = a.TransactionNo
        AND b.SequenceNo = a.SequenceNo

    LEFT JOIN Item c
        ON c.ItemID = a.ItemID

    LEFT JOIN
    (
        SELECT DISTINCT
            TransactionNo
        FROM #tempApotik
    ) d
        ON d.TransactionNo = a.TransactionNo

    WHERE
        a.RegistrationNo IN
        (
            SELECT RegistrationNo
            FROM #RegistrationFilter
        )
        AND
        (
            a.ReferenceNo = ''
            OR d.TransactionNo IS NOT NULL
            OR LEFT(a.ReferenceNo,3) = 'RSP'
        )

    ------------------------------------------------------------
    -- 6. KOMPONEN TARIF
    ------------------------------------------------------------
    UNION ALL

    SELECT
        a.RegistrationNo,
        a.TransactionNo,
        a.SequenceNo,
        a.ExecutionDate,
        a.ItemID,

        c.Price AS AmountDetail,

        NULL,

        CASE
            WHEN b.TransactionNo IS NULL
                THEN a.Price
            ELSE NULL
        END AS Price,

        NULL,

        NULL AS total,

        c.TariffComponentID,

        NULL,

        d.ItemName,

        e.ParamedicName,

        0

    FROM vwRegistrationTransaction a

    LEFT JOIN
    (
        SELECT
            TransactionNo,
            SequenceNo,
            COUNT(TariffComponentID) AS jumlah

        FROM TransChargesItemComp

        WHERE TariffComponentID IN
        (
            '02','03','04'
        )

        GROUP BY
            TransactionNo,
            SequenceNo
    ) b
        ON b.TransactionNo = a.TransactionNo
        AND b.SequenceNo = a.SequenceNo

    LEFT JOIN TransChargesItemComp c
        ON c.TransactionNo = a.TransactionNo
        AND c.SequenceNo = b.SequenceNo

    LEFT JOIN Item d
        ON d.ItemID = a.ItemID

    LEFT JOIN Paramedic e
        ON e.ParamedicID = c.ParamedicID

    WHERE
        a.RegistrationNo IN
        (
            SELECT RegistrationNo
            FROM #RegistrationFilter
        )
        AND b.jumlah > 0

    ------------------------------------------------------------
    -- 7. DETAIL APOTIK
    ------------------------------------------------------------
    UNION ALL

    SELECT *, 0
    FROM #tempApotik

    ------------------------------------------------------------
    -- 8. DETAIL OPTIK
    ------------------------------------------------------------
    UNION ALL

    SELECT *, 0
    FROM #tempOptik;

    ------------------------------------------------------------
    -- 9. TAMBAHKAN HEADER FARMASI
    --
    -- Header dibuat berdasarkan TransactionNo farmasi.
    -- Tidak menambah nominal billing.
    ------------------------------------------------------------
    INSERT INTO #temp
    (
        RegistrationNo,
        TransactionNo,
        SequenceNo,
        ExecutionDate,
        ItemID,
        AmountDetail,
        ChargeQuantity,
        Harga,
        DiscountAmount,
        total,
        Urut,
        TransactionDate,
        ItemNameAwal,
        ParamedicName,
        additionaltariff
    )
    SELECT
        fs.RegistrationNo,

        fs.TransactionNo,

        '000' AS SequenceNo,

        fs.FirstExecutionDate AS ExecutionDate,

        NULL AS ItemID,

        NULL AS AmountDetail,

        NULL AS ChargeQuantity,

        NULL AS Harga,

        NULL AS DiscountAmount,

        NULL AS total,

        '00' AS Urut,

        fs.FirstExecutionDate AS TransactionDate,

        'Farmasi' AS ItemNameAwal,

        '' AS ParamedicName,

        0 AS additionaltariff

    FROM #FarmasiSort fs;

    ------------------------------------------------------------
    -- 10. FINAL SELECT
    --
    -- STRUKTUR KOLOM TETAP SAMA DENGAN ORIGINAL
    ------------------------------------------------------------
    SELECT
        a.*,

        CASE
            WHEN TariffComponentName IS NULL
                THEN ItemNameAwal

            ELSE
                '- ' +
                CASE
                    WHEN ISNULL(ParamedicName,'') = ''
                        THEN TariffComponentName

                    WHEN ISNULL(ParamedicName,'')
                         LIKE '%spm%'
                        THEN 'Dr. Mata'

                    WHEN ISNULL(ParamedicName,'')
                         LIKE '%SpAN%'
                        THEN 'Dr. Anestesi'

                    ELSE TariffComponentName
                END
        END
        +
        CASE
            WHEN ISNULL(ParamedicName,'') != ''
                THEN ' ( ' + ParamedicName + ' ) '
            ELSE ''
        END AS ItemName,

        GuarantorName,

        RegistrationDate,

        f.MedicalNo,

        g.RoomName,

        FirstName + ' ' +
        MiddleName + ' ' +
        LastName AS PatientName,

        @DownPayment AS DownPayment,

        @PaymentAmount AS PaymentAmount,

        (
            SELECT SUM(total)
            FROM #temp
        )
        - @PaymentAmount
        - @DiskonPembayaran AS Sisa,

        @Promo AS Promo,

        @DiskonPembayaran AS DiskonPembayaran

    FROM #temp a

    LEFT JOIN TariffComponent c
        ON c.TariffComponentID = a.Urut

    LEFT JOIN Registration d
        ON d.RegistrationNo = a.RegistrationNo

    LEFT JOIN Guarantor e
        ON e.GuarantorID = d.GuarantorID

    LEFT JOIN vw_patientcenter f
        ON f.PatientID = d.PatientID

    LEFT JOIN ServiceRoom g
        ON g.RoomID = d.RoomID

    ------------------------------------------------------------
    -- Referensi untuk menjaga grouping farmasi
    -- Tidak menambah kolom pada SELECT terakhir
    ------------------------------------------------------------
    LEFT JOIN #FarmasiSort fs
        ON fs.RegistrationNo = a.RegistrationNo
        AND fs.TransactionNo = a.TransactionNo

    ------------------------------------------------------------
    -- 11. FINAL ORDERING
    ------------------------------------------------------------
    ORDER BY

        -- Urutan waktu transaksi
        COALESCE(
            fs.FirstExecutionDate,
            a.ExecutionDate
        ) ASC,

        -- Urutan nomor transaksi
        a.TransactionNo ASC,

        -- Header farmasi terlebih dahulu
        CASE
            WHEN a.ItemNameAwal = 'Farmasi'
                 AND a.SequenceNo = '000'
                THEN 0

            WHEN a.SequenceNo = '999'
                 AND fs.TransactionNo IS NOT NULL
                THEN 1

            ELSE 2
        END ASC,

        -- Urutan detail tindakan
        a.SequenceNo ASC,

        -- Urutan komponen tarif
        a.Urut ASC;

END;
GO
