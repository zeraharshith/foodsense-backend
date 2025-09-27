require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const csv = require('csv-parser');
const XLSX = require('xlsx');
const nodemailer = require('nodemailer');
const Razorpay = require('razorpay');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const app = express();
app.use(helmet());
const allowedOrigin = process.env.ALLOWED_ORIGIN || '*';
app.use(cors({ origin: allowedOrigin }));
app.use(express.json());
const authLimiter = rateLimit({ windowMs: 1*60*1000, max: 3, message: { error: 'Too many attempts, try later' } });
const upload = multer({ storage: multer.memoryStorage() });
const JWT_SECRET = process.env.JWT_SECRET || 'devsecret';
const TRIAL_DAYS = Number(process.env.TRIAL_DAYS || 14);
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || '';
const razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID||'', key_secret: process.env.RAZORPAY_KEY_SECRET||'' });
function signToken(u){ return jwt.sign({ userId: u.id }, JWT_SECRET, { expiresIn: '30d' }); }
async function getUserFromToken(req){ const h = req.headers.authorization; if(!h) return null; try{ const token = h.split(' ')[1]; const d = jwt.verify(token, JWT_SECRET); const user = await prisma.user.findUnique({ where: { id: d.userId } }); return user; }catch(e){ return null; } }
async function authMiddleware(req,res,next){ const user = await getUserFromToken(req); if(!user) return res.status(401).json({ error: 'unauthorized' }); req.user = user; next(); }
function checkSubscriptionMiddleware(req,res,next){ const now = new Date(); if(!req.user) return res.status(401).json({ error: 'unauthorized' }); if(req.user.subscribed) return next(); if(new Date(req.user.trialEndsAt) > now) return next(); return res.status(402).json({ error: 'subscription_required' }); }
// Auth
app.post('/api/auth/signup', authLimiter, async (req,res)=>{ try{ const { name, email, password } = req.body; if(!email||!password) return res.status(400).json({ error:'missing' }); const exists = await prisma.user.findUnique({ where: { email } }); if(exists) return res.status(400).json({ error:'user_exists' }); const hashed = await bcrypt.hash(password, 10); const trialEndsAt = new Date(Date.now() + TRIAL_DAYS*24*60*60*1000); const user = await prisma.user.create({ data: { name, email, password: hashed, trialEndsAt } }); res.json({ token: signToken(user), user: { id: user.id, email: user.email } }); }catch(e){ console.error(e); res.status(500).json({ error:'server_error' }); } });
app.post('/api/auth/login', authLimiter, async (req,res)=>{ try{ const { email, password } = req.body; const user = await prisma.user.findUnique({ where: { email } }); if(!user) return res.status(401).json({ error:'invalid' }); const ok = await bcrypt.compare(password, user.password); if(!ok) return res.status(401).json({ error:'invalid' }); await prisma.user.update({ where: { id: user.id }, data: { lastLogin: new Date() } }); res.json({ token: signToken(user) }); }catch(e){ console.error(e); res.status(500).json({ error:'server_error' }); } });
// Inventory
app.get('/api/inventory', authMiddleware, checkSubscriptionMiddleware, async (req,res)=>{ const items = await prisma.inventory.findMany({ where: { userId: req.user.id } }); res.json(items); });
app.post('/api/inventory', authMiddleware, checkSubscriptionMiddleware, async (req,res)=>{ const { name, quantity, costPrice, sellPrice, expiry } = req.body; const item = await prisma.inventory.create({ data: { name, quantity: Number(quantity||0), costPrice: Number(costPrice||0), sellPrice: Number(sellPrice||0), expiry: expiry? new Date(expiry): null, userId: req.user.id } }); await prisma.user.update({ where: { id: req.user.id }, data: { lastAction: 'Added inventory' } }); res.json(item); });
app.delete('/api/inventory/:id', authMiddleware, checkSubscriptionMiddleware, async (req,res)=>{ await prisma.inventory.delete({ where: { id: Number(req.params.id) } }); res.json({ success: true }); });
// Sales upload
app.post('/api/sales/upload', authMiddleware, checkSubscriptionMiddleware, upload.single('file'), async (req,res)=>{ try{ const file = req.file; if(!file) return res.status(400).json({ error:'nofile' }); const name = file.originalname.toLowerCase(); if(name.endsWith('.csv')){ const stream = require('stream'); const s = new stream.Readable(); s.push(file.buffer); s.push(null); const rows=[]; s.pipe(csv()).on('data', r=>rows.push(r)).on('end', async ()=>{ for(const r of rows){ const amount = Number(r.amount || r.sales || r.quantity || 0); const date = r.date? new Date(r.date): new Date(); await prisma.sales.create({ data: { amount, date, userId: req.user.id } }); } await prisma.user.update({ where: { id: req.user.id }, data: { lastAction: 'Uploaded sales' } }); res.json({ imported: rows.length }); }); } else if(name.endsWith('.xls') || name.endsWith('.xlsx')){ const workbook = XLSX.read(file.buffer, { type: 'buffer' }); const sheet = workbook.Sheets[workbook.SheetNames[0]]; const json = XLSX.utils.sheet_to_json(sheet); for(const r of json){ const amount = Number(r.amount || r.sales || r.quantity || 0); const date = r.date? new Date(r.date): new Date(); await prisma.sales.create({ data: { amount, date, userId: req.user.id } }); } await prisma.user.update({ where: { id: req.user.id }, data: { lastAction: 'Uploaded sales' } }); res.json({ imported: json.length }); } else { return res.status(400).json({ error: 'unsupported_format' }); } }catch(e){ console.error(e); res.status(500).json({ error:'server_error' }); } });
app.get('/api/sales', authMiddleware, checkSubscriptionMiddleware, async (req,res)=>{ const data = await prisma.sales.findMany({ where: { userId: req.user.id }, orderBy: { date: 'asc' } }); res.json(data); });
// Profit
app.get('/api/profit', authMiddleware, checkSubscriptionMiddleware, async (req,res)=>{ const items = await prisma.inventory.findMany({ where: { userId: req.user.id } }); const totalProfit = items.reduce((acc, i) => acc + ((Number(i.sellPrice||0) - Number(i.costPrice||0))*Number(i.quantity||0)), 0); res.json({ totalProfit }); });
// Feedback + email
app.post('/api/feedback', authMiddleware, checkSubscriptionMiddleware, async (req,res)=>{ try{ const { rating, message } = req.body; const fb = await prisma.feedback.create({ data: { rating: Number(rating||0), message: message||'', userId: req.user.id } }); if(process.env.SMTP_USER && process.env.SMTP_PASS && process.env.ADMIN_EMAIL){ const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT||587), secure: false, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } }); const user = await prisma.user.findUnique({ where: { id: req.user.id } }); await transporter.sendMail({ from: process.env.SMTP_USER, to: process.env.ADMIN_EMAIL, subject: `Feedback from Shop #${user.id} - ${user.name || user.email}`, text: `Shop ID: ${user.id}\nShop Name: ${user.name || user.email}\nRating: ${rating}\nMessage: ${message}` }); } res.json({ success: true, feedback: fb }); }catch(e){ console.error(e); res.status(500).json({ error:'server_error' }); } });
// Recommendations
app.get('/api/recommendations', authMiddleware, checkSubscriptionMiddleware, async (req,res)=>{ try{ const top = await prisma.sales.findMany({ where: { userId: req.user.id }, take: 5, orderBy: { amount: 'desc' } }); res.json({ weatherNote: '', topProducts: top.map(t => ({ date: t.date, amount: t.amount })) }); }catch(e){ console.error(e); res.status(500).json({ error:'server_error' }); } });
// PDF report
app.get('/api/report', authMiddleware, checkSubscriptionMiddleware, async (req,res)=>{ try{ const PDFDocument = require('pdfkit'); res.setHeader('Content-Type','application/pdf'); const doc = new PDFDocument(); doc.pipe(res); doc.fontSize(18).text('FoodSense Report', { align: 'center' }); const items = await prisma.inventory.findMany({ where: { userId: req.user.id } }); doc.moveDown().fontSize(14).text('Inventory:'); items.forEach(i => doc.text(`${i.name} - Qty:${i.quantity} Cost:${i.costPrice} Price:${i.sellPrice}`)); const sales = await prisma.sales.findMany({ where: { userId: req.user.id } }); doc.addPage().fontSize(14).text('Sales:'); sales.forEach(s => doc.text(`${s.date.toISOString().split('T')[0]} - ₹${s.amount}`)); doc.end(); }catch(e){ console.error(e); res.status(500).json({ error:'server_error' }); } });
// Subscription (Razorpay)
app.post('/api/subscribe/create-order', authMiddleware, async (req,res)=>{ try{ const amount = Number(req.body.amount || 49900); const order = await razorpay.orders.create({ amount, currency: 'INR', receipt: `rcpt_${req.user.id}_${Date.now()}` }); res.json(order); }catch(e){ console.error(e); res.status(500).json({ error:'server_error' }); } });
app.post('/api/subscribe/verify', authMiddleware, async (req,res)=>{ try{ const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body; const crypto = require('crypto'); const body = razorpay_order_id + '|' + razorpay_payment_id; const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET||'').update(body.toString()).digest('hex'); if(expected === razorpay_signature){ await prisma.user.update({ where: { id: req.user.id }, data: { subscribed: true } }); res.json({ success: true }); } else { res.status(400).json({ error:'invalid_signature' }); } }catch(e){ console.error(e); res.status(500).json({ error:'server_error' }); } });
app.get('/api/health', (_,res)=> res.json({ ok:true }));
const port = process.env.PORT || 4000;
app.listen(port, ()=> console.log('Server running on', port));
